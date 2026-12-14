'use client';

import { useCallback, useState } from 'react';
import { isBroadcastBannerName } from '@/lib/broadcast-banner';
import { optimizeMailImage } from './optimize-image';

export type MailImageLibrary = { status: 'loading' | 'error' } | { status: 'ready'; files: { name: string; createdAt: string }[] };
export type MailImageUpload = { name: string } | { error: 'size' | 'format' | 'upload' };

/**
 * Mailing images through the existing MediaAsset endpoints (PR #109): upload with
 * `purpose=broadcast-banner` (JPEG/PNG ≤ 1 MB, bytes checked on the server, file protected from
 * deletion and replacement) and the list of uploaded ones for reuse. Nothing new on the server:
 * a picked image up to 10 MB is optimized in the browser first (optimize-image.ts).
 */
export type MailImages = {
    library: MailImageLibrary | null;
    loadLibrary: () => Promise<void>;
    src?: (name: string) => string;
    upload: (file: File) => Promise<MailImageUpload>;
};

export function useMailImages(): MailImages {
    const [library, setLibrary] = useState<MailImageLibrary | null>(null);

    const loadLibrary = useCallback(async () => {
        setLibrary({ status: 'loading' });
        try {
            const response = await fetch('/api/admin/media?purpose=broadcast-banner', { cache: 'no-store' });
            if (!response.ok) throw new Error('Image list unavailable');
            const { files } = await response.json() as { files: { name: string; createdAt: string }[] };
            setLibrary({ status: 'ready', files: files.filter(({ name }) => isBroadcastBannerName(name)) });
        } catch {
            setLibrary({ status: 'error' });
        }
    }, []);

    const upload = useCallback(async (file: File): Promise<MailImageUpload> => {
        const optimized = await optimizeMailImage(file);
        if ('error' in optimized) return optimized;
        try {
            const form = new FormData();
            form.append('file', optimized.file);
            form.append('purpose', 'broadcast-banner');
            const response = await fetch('/api/admin/content/upload', { method: 'POST', body: form });
            const uploaded = await response.json() as { name?: unknown; error?: unknown };
            if (!response.ok || typeof uploaded.name !== 'string' || !isBroadcastBannerName(uploaded.name)) {
                return { error: uploaded.error === 'unsupported_file_type' ? 'format' : 'upload' };
            }
            // A loaded list shows the new image at once.
            if (library) void loadLibrary();
            return { name: uploaded.name };
        } catch {
            return { error: 'upload' };
        }
    }, [library, loadLibrary]);

    return { library, loadLibrary, upload };
}
