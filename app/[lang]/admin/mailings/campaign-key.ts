import { useRef } from 'react'

/** Reuse the key when the exact request is retried in this editor. */
export function useCampaignKey(): (body: string) => string {
    const last = useRef<{ body: string; key: string } | null>(null);
    return body => {
        if (last.current?.body !== body) last.current = { body, key: crypto.randomUUID() };
        return last.current.key;
    };
}
