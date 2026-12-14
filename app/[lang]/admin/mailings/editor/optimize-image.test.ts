import { describe, expect, it } from 'vitest';
import { BROADCAST_BANNER_MAX_BYTES } from '@/lib/broadcast-banner';
import { MAIL_IMAGE_MAX_WIDTH, encodeAttempts, firstImageFile, hasFiles, isPickableImage, planImage } from './optimize-image';

describe('planImage', () => {
    it('keeps a JPEG or PNG within the server limit and the letter width as it is', () => {
        expect(planImage({ size: BROADCAST_BANNER_MAX_BYTES, type: 'image/jpeg' }, 1200, 800)).toEqual({ keep: true });
        expect(planImage({ size: 1000, type: 'image/png' }, 600, 300)).toEqual({ keep: true });
    });

    it('redraws a large file at most 1200 px wide with the same proportions', () => {
        expect(planImage({ size: 8 * 1024 * 1024, type: 'image/jpeg' }, 4000, 3000)).toEqual({ keep: false, width: MAIL_IMAGE_MAX_WIDTH, height: 900 });
        expect(planImage({ size: 3 * 1024 * 1024, type: 'image/png' }, 800, 2000)).toEqual({ keep: false, width: 800, height: 2000 });
    });

    it('redraws a wide image even when the file is small, and always a WebP', () => {
        expect(planImage({ size: 500_000, type: 'image/jpeg' }, 2400, 600)).toEqual({ keep: false, width: 1200, height: 300 });
        expect(planImage({ size: 10_000, type: 'image/webp' }, 400, 200)).toEqual({ keep: false, width: 400, height: 200 });
    });
});

describe('encodeAttempts', () => {
    it('tries JPEG at falling quality before shrinking, keeping proportions, down to 320 px', () => {
        const attempts = encodeAttempts(1200, 600, false);
        expect(attempts.slice(0, 4).map((a) => a.quality)).toEqual([0.9, 0.84, 0.78, 0.72]);
        expect(attempts.every((a) => a.type === 'image/jpeg')).toBe(true);
        expect(attempts.every((a) => Math.abs(a.width / a.height - 2) < 0.02)).toBe(true);
        expect(attempts.at(-1)?.width).toBe(320);
        expect(new Set(attempts.map((a) => a.width)).size).toBeGreaterThan(3);
    });

    it('keeps PNG for transparent images', () => {
        const attempts = encodeAttempts(1000, 1000, true);
        expect(attempts.every((a) => a.type === 'image/png' && a.quality === undefined)).toBe(true);
        expect(attempts[0]).toMatchObject({ width: 1000, height: 1000 });
    });
});

describe('dropped and pasted files', () => {
    it('accepts JPEG, PNG and WebP only', () => {
        expect(['image/jpeg', 'image/png', 'image/webp'].every(isPickableImage)).toBe(true);
        expect(isPickableImage('image/gif')).toBe(false);
        expect(isPickableImage('application/pdf')).toBe(false);
    });

    it('takes the first usable image and tells a file drag from a block drag', () => {
        expect(firstImageFile([{ type: 'text/plain' }, { type: 'image/png', name: 'a' }, { type: 'image/jpeg' }])).toEqual({ type: 'image/png', name: 'a' });
        expect(firstImageFile([{ type: 'application/pdf' }])).toBeNull();
        expect(firstImageFile(null)).toBeNull();
        expect(hasFiles({ types: ['Files'] })).toBe(true);
        expect(hasFiles({ types: ['text/plain'] })).toBe(false);
        expect(hasFiles(null)).toBe(false);
    });
});
