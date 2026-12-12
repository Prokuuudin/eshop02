'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MailDraftContent, MailScenario } from '@/lib/mailings/saved-mail';
import type { MailHint } from './editor/mail-editor-model';
import { useUnsavedChangesWarning } from './editor/useUnsavedChangesWarning';
import { createDraftSaver, type DraftSaver, type FlushResult, type SaveOutcome, type SaverState } from './draft-saver';
import { draftKey, draftMeaningful, type OpenedDraft } from './draft-model';

/** How a send route answered, for the draft (stage 4b): the `draft` field, or the refusal. */
export type DraftSendAnswer = { status: number; data: Record<string, unknown> } | 'network';

/** What the send code of a composer needs from the draft: save before, report after. */
export type DraftSendBridge = {
    prepare(): Promise<{ ok: true; draftId: string; draftRevision: number } | { ok: false; hint: MailHint }>
    settle(answer: DraftSendAnswer): Promise<void>
};

export type DraftPersistence = {
    scenario: MailScenario
    /** The form as it would be saved: «Сохранить как шаблон» copies its content (stage 4c). */
    content: MailDraftContent
    state: SaverState
    name: string
    setName: (name: string) => void
    readonly: boolean
    /** «Сохранить черновик» / «Повторить». */
    save: () => Promise<FlushResult>
    saveAsCopy: () => Promise<FlushResult>
    /** Reloads the saved version (the caller confirmed losing local changes). */
    openSaved: () => void
    bridge: DraftSendBridge
};

const API = '/api/admin/mailings/drafts';
const str = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);
const num = (value: unknown): number | undefined => (typeof value === 'number' ? value : undefined);

async function readJson(res: Response): Promise<Record<string, unknown>> {
    return await res.json().catch(() => ({})) as Record<string, unknown>;
}

/** A save or create answer as the saver understands it. */
function outcomeOf(res: Response, data: Record<string, unknown>, id: string | null): SaveOutcome {
    if (res.ok) {
        const savedId = str(data.id) ?? id;
        const revision = num(data.revision);
        if (!savedId || revision === undefined) return { ok: false, kind: 'error', hint: { error: 'internal_error' } };
        return { ok: true, id: savedId, revision, updatedAt: str(data.updatedAt) ?? new Date().toISOString() };
    }
    const error = str(data.error) ?? 'internal_error';
    if (error === 'draft_conflict') return { ok: false, kind: 'conflict', revision: num(data.revision), updatedAt: str(data.updatedAt), updatedByName: str(data.updatedByName) };
    if (error === 'not_found') return { ok: false, kind: 'not_found' };
    if (error === 'draft_not_editable') return { ok: false, kind: 'not_editable', status: str(data.status) ?? 'sending' };
    if (error === 'attachment_not_found') return { ok: false, kind: 'error', hint: { error: 'asset_not_found' } };
    return { ok: false, kind: 'error', hint: { error, path: str(data.path), reason: str(data.reason), max: num(data.max) } };
}

/**
 * Keeps the mailing form saved as a draft (plan «Автосохранение и защита от перезаписи»): created on
 * the first meaningful input, saved 3 s after the last change and by «Сохранить черновик», never
 * overwriting a newer revision. The page address gets `?draft=<id>` so the work continues after
 * the browser is closed. `active` is false for the scenario not shown: it then saves nothing.
 */
export function useDraftPersistence({ scenario, opened, seedName, content, active, warning, copyName }: {
    scenario: MailScenario
    opened: OpenedDraft | null
    /** The starting name of a new mailing from a template (stage 4c). */
    seedName?: string
    content: MailDraftContent
    active: boolean
    /** The leave-the-page question while changes are unsaved. */
    warning: string
    /** The name of a copy made after a conflict. */
    copyName: (name: string) => string
}): DraftPersistence {
    const [name, setName] = useState(opened?.name ?? seedName ?? '');
    const key = useMemo(() => draftKey(name, content), [name, content]);
    const [state, setState] = useState<SaverState | null>(null);
    const [saver] = useState<DraftSaver>(() => createDraftSaver({
        initial: opened
            ? { id: opened.id, revision: opened.revision, key: draftKey(opened.name, opened.content), savedAt: opened.updatedAt, status: opened.status }
            : undefined,
        onChange: setState,
        save: async ({ id, revision, name: draftName, content: draftContent }) => {
            const res = await fetch(id ? `${API}/${encodeURIComponent(id)}` : API, {
                method: id ? 'PUT' : 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(id
                    ? { expectedRevision: revision, name: draftName, content: draftContent }
                    : { scenario, name: draftName, content: draftContent }),
            });
            return outcomeOf(res, await readJson(res), id);
        },
    }));
    // No dispose on unmount: Strict Mode unmounts once on purpose, and a pending save of a form
    // the administrator just left should still reach the draft.
    const current = state ?? saver.state();

    useEffect(() => {
        if (!active) return;
        saver.update({ key, name: name.trim(), content, meaningful: draftMeaningful(content, name) });
    }, [active, content, key, name, saver]);

    // The address names the draft, so a reload or a copied link opens it.
    const currentId = current.id;
    useEffect(() => {
        if (!currentId || !active) return;
        const url = new URL(window.location.href);
        if (url.searchParams.get('draft') === currentId) return;
        url.search = '';
        url.searchParams.set('draft', currentId);
        window.history.replaceState(window.history.state, '', url.toString());
    }, [active, currentId]);

    const readonly = current.phase === 'readonly';
    // Leaving asks only while something would be lost: unsaved changes or a save in flight.
    const [leaving, setLeaving] = useState<string | null>(null);
    const unsaved = !readonly && current.phase !== 'empty' && (current.dirty || current.phase === 'saving');
    useUnsavedChangesWarning(active && unsaved && leaving === null, warning);
    useEffect(() => { if (leaving) window.location.assign(leaving); }, [leaving]);

    /** Reloads the saved draft (local changes are dropped; the caller asked for confirmation). */
    const openSaved = useCallback(() => {
        if (!currentId) return;
        const url = new URL(window.location.href);
        url.search = '';
        url.searchParams.set('draft', currentId);
        setLeaving(url.toString());
    }, [currentId]);

    const saveAsCopy = useCallback(async (): Promise<FlushResult> => {
        const copy = copyName(name);
        const result = await saver.saveAsCopy(copy);
        if (result.ok) setName(copy);
        return result;
    }, [copyName, name, saver]);

    const bridge = useMemo<DraftSendBridge>(() => ({
        async prepare() {
            saver.beginSend();
            const saved = await saver.flush();
            if (!saved.ok) {
                saver.settleSend(null);
                return saved;
            }
            return { ok: true, draftId: saved.id, draftRevision: saved.revision };
        },
        async settle(answer) {
            if (answer !== 'network') {
                const draft = answer.data.draft as { status?: unknown; revision?: unknown } | undefined;
                if (draft && typeof draft.status === 'string') {
                    saver.settleSend({ status: draft.status, revision: num(draft.revision) });
                    return;
                }
                const error = str(answer.data.error);
                if (error === 'draft_conflict') {
                    saver.settleSend({ conflict: { revision: num(answer.data.revision), updatedAt: str(answer.data.updatedAt), updatedByName: str(answer.data.updatedByName) } });
                } else if (error === 'draft_not_found') {
                    saver.settleSend({ missing: true });
                } else if (error === 'draft_not_editable') {
                    saver.settleSend({ status: str(answer.data.status) ?? 'sending', revision: num(answer.data.revision) });
                } else {
                    // Refused before the draft moved to `sending` (a check of the route): still a draft.
                    saver.settleSend(null);
                }
                return;
            }
            // The answer was lost: the draft's own status says what happened. A send may still be
            // running, so a draft at another revision is a conflict, never something to overwrite.
            const { id, revision } = saver.state();
            try {
                const res = await fetch(`${API}/${encodeURIComponent(id ?? '')}`, { cache: 'no-store' });
                if (res.status === 404) { saver.settleSend({ missing: true }); return; }
                const data = await readJson(res);
                const draft = data.draft as { status?: unknown; revision?: unknown; updatedAt?: unknown; updatedByName?: unknown } | undefined;
                if (!res.ok || !draft || typeof draft.status !== 'string') throw new Error('unreadable');
                if (draft.status !== 'draft') saver.settleSend({ status: draft.status, revision: num(draft.revision) });
                else if (num(draft.revision) !== revision) saver.settleSend({ conflict: { revision: num(draft.revision), updatedAt: str(draft.updatedAt), updatedByName: str(draft.updatedByName) } });
                else saver.settleSend(null);
            } catch {
                // Unknown: stay read-only until the page is reopened (never send twice by accident).
                saver.settleSend({ status: 'sending' });
            }
        },
    }), [saver]);

    return {
        scenario, content, state: current, name, setName, readonly,
        save: () => saver.flush(),
        saveAsCopy, openSaved, bridge,
    };
}


/**
 * A send bridge usable before the persistence exists: the composer hooks need it as an argument,
 * the persistence needs their state. `connect` attaches the real one after render.
 */
export function useLateBridge(): { bridge: DraftSendBridge; connect: (target: DraftSendBridge) => void } {
    const target = useRef<DraftSendBridge | null>(null);
    const bridge = useMemo<DraftSendBridge>(() => ({
        prepare: () => (target.current ? target.current.prepare() : Promise.resolve({ ok: false as const, hint: { error: 'draft_not_saved' } })),
        settle: (answer) => (target.current ? target.current.settle(answer) : Promise.resolve()),
    }), []);
    const connect = useCallback((next: DraftSendBridge) => { target.current = next; }, []);
    return { bridge, connect };
}
