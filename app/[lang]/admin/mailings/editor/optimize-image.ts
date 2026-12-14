import { BROADCAST_BANNER_MAX_BYTES, broadcastBannerMime } from '@/lib/broadcast-banner';

/** The largest file an administrator may pick; it is optimized in the browser before upload. */
export const MAIL_IMAGE_PICK_MAX_BYTES = 10 * 1024 * 1024;
/** What may be picked, dropped or pasted (the upload is always JPEG or PNG). */
export const MAIL_IMAGE_PICK_ACCEPT = 'image/jpeg,image/png,image/webp';
/** Twice the 600 px letter width: sharp on high-density screens, small enough for email. */
export const MAIL_IMAGE_MAX_WIDTH = 1200;
const MIN_WIDTH = 320;
const JPEG_QUALITIES = [0.9, 0.84, 0.78, 0.72] as const;

export type ImageOutput = 'image/jpeg' | 'image/png';
export type OptimizePlan = { keep: true } | { keep: false; width: number; height: number };

export function isPickableImage(mime: string): boolean {
    return broadcastBannerMime(mime) || mime === 'image/webp';
}

/**
 * Whether a picked file can be uploaded as it is (a JPEG or PNG within the server limit and the
 * letter width) or must be redrawn, and at which size. Proportions are always kept.
 */
export function planImage(file: { size: number; type: string }, width: number, height: number): OptimizePlan {
    if (broadcastBannerMime(file.type) && file.size <= BROADCAST_BANNER_MAX_BYTES && width <= MAIL_IMAGE_MAX_WIDTH) return { keep: true };
    return scaled(width, height, Math.min(width, MAIL_IMAGE_MAX_WIDTH));
}

function scaled(width: number, height: number, target: number): { keep: false; width: number; height: number } {
    const w = Math.max(1, Math.round(target));
    return { keep: false, width: w, height: Math.max(1, Math.round((height * w) / width)) };
}

/**
 * The encodings to try, best first: JPEG at falling quality for an opaque image, PNG for one with
 * transparency, and then the same at a smaller width, never below 320 px.
 */
export function encodeAttempts(width: number, height: number, transparent: boolean): { width: number; height: number; type: ImageOutput; quality?: number }[] {
    const attempts: { width: number; height: number; type: ImageOutput; quality?: number }[] = [];
    let target = width;
    for (;;) {
        const size = scaled(width, height, target);
        if (transparent) attempts.push({ width: size.width, height: size.height, type: 'image/png' });
        else for (const quality of JPEG_QUALITIES) attempts.push({ width: size.width, height: size.height, type: 'image/jpeg', quality });
        if (target <= MIN_WIDTH) break;
        target = Math.max(MIN_WIDTH, Math.round(target * 0.8));
    }
    return attempts;
}

export type OptimizedImage = { file: File } | { error: 'size' | 'format' };

function hasTransparency(context: CanvasRenderingContext2D, width: number, height: number): boolean {
    const { data } = context.getImageData(0, 0, width, height);
    for (let i = 3; i < data.length; i += 4) if (data[i] < 255) return true;
    return false;
}

function toBlob(canvas: HTMLCanvasElement, type: ImageOutput, quality?: number): Promise<Blob | null> {
    return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

function outputName(name: string, type: ImageOutput): string {
    const base = name.replace(/\.[^.]*$/u, '') || 'image';
    return `${base}.${type === 'image/png' ? 'png' : 'jpg'}`;
}

/**
 * Browser-only: makes a picked, dropped or pasted image (JPEG, PNG or WebP up to 10 MB) fit the
 * mailing upload rule (JPEG or PNG up to 1 MB, checked again by the server). Small enough files
 * are sent unchanged; larger ones are redrawn at most 1200 px wide with their proportions, as a
 * high-quality JPEG, or as PNG when they have transparent pixels.
 */
export async function optimizeMailImage(file: File): Promise<OptimizedImage> {
    if (!isPickableImage(file.type) || !file.size) return { error: 'format' };
    if (file.size > MAIL_IMAGE_PICK_MAX_BYTES) return { error: 'size' };
    let bitmap: ImageBitmap;
    try {
        bitmap = await createImageBitmap(file);
    } catch {
        return { error: 'format' };
    }
    try {
        const plan = planImage(file, bitmap.width, bitmap.height);
        if (plan.keep) return { file };
        const canvas = document.createElement('canvas');
        const context = canvas.getContext('2d', { willReadFrequently: true });
        if (!context) return { error: 'format' };
        const draw = (width: number, height: number) => {
            canvas.width = width;
            canvas.height = height;
            context.imageSmoothingEnabled = true;
            context.imageSmoothingQuality = 'high';
            context.clearRect(0, 0, width, height);
            context.drawImage(bitmap, 0, 0, width, height);
        };
        draw(plan.width, plan.height);
        const transparent = file.type !== 'image/jpeg' && hasTransparency(context, plan.width, plan.height);
        for (const attempt of encodeAttempts(plan.width, plan.height, transparent)) {
            if (canvas.width !== attempt.width) draw(attempt.width, attempt.height);
            if (!transparent) {
                // JPEG has no transparency: paint it on white, as the letter background.
                context.globalCompositeOperation = 'destination-over';
                context.fillStyle = '#ffffff';
                context.fillRect(0, 0, attempt.width, attempt.height);
                context.globalCompositeOperation = 'source-over';
            }
            const blob = await toBlob(canvas, attempt.type, attempt.quality);
            if (blob && blob.size > 0 && blob.size <= BROADCAST_BANNER_MAX_BYTES) {
                return { file: new File([blob], outputName(file.name, attempt.type), { type: attempt.type }) };
            }
        }
        return { error: 'size' };
    } finally {
        bitmap.close();
    }
}

/** Whether a drag carries files (not a block being reordered, which carries text). */
export function hasFiles(transfer: { types: ArrayLike<string> | readonly string[] } | null | undefined): boolean {
    return !!transfer && Array.from(transfer.types).includes('Files');
}

/** The first image a drop or paste carries that the editor can take. */
export function firstImageFile<T extends { type: string }>(files: ArrayLike<T> | null | undefined): T | null {
    return files ? Array.from(files).find((file) => isPickableImage(file.type)) ?? null : null;
}
