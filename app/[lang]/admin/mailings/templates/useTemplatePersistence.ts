'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import type { MailTemplateContent, MailTemplateKind } from '@/lib/mailings/saved-mail';
import { useUnsavedChangesWarning } from '../editor/useUnsavedChangesWarning';
import { createDraftSaver, type DraftSaver, type FlushResult, type SaveOutcome, type SaverState } from '../draft-saver';
import { draftKey } from '../draft-model';
import { templateMeaningful, type OpenedTemplate } from '../template-model';

export type TemplatePersistence = {
    state: SaverState
    name: string
    setName: (name: string) => void
    /** The caller may not change this kind (a service template without canNotify). */
    readonly: boolean
    save: () => Promise<FlushResult>
    saveAsCopy: () => Promise<FlushResult>
    openSaved: () => void
};

const API = '/api/admin/mailings/templates';
const str = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);
const num = (value: unknown): number | undefined => (typeof value === 'number' ? value : undefined);

function outcomeOf(res: Response, data: Record<string, unknown>, id: string | null): SaveOutcome {
    if (res.ok) {
        const savedId = str(data.id) ?? id;
        const revision = num(data.revision);
        if (!savedId || revision === undefined) return { ok: false, kind: 'error', hint: { error: 'internal_error' } };
        return { ok: true, id: savedId, revision, updatedAt: str(data.updatedAt) ?? new Date().toISOString() };
    }
    const error = str(data.error) ?? 'internal_error';
    if (error === 'template_conflict') return { ok: false, kind: 'conflict', revision: num(data.revision), updatedAt: str(data.updatedAt), updatedByName: str(data.updatedByName) };
    if (error === 'not_found') return { ok: false, kind: 'not_found' };
    return { ok: false, kind: 'error', hint: { error, path: str(data.path), reason: str(data.reason), max: num(data.max) } };
}

/** The editor's address for a template: `…/mailings/templates/<id>` (replacing `new`). */
function templateUrl(id: string): string {
    const url = new URL(window.location.href);
    url.search = '';
    url.pathname = url.pathname.replace(/\/templates\/[^/]+\/?$/u, `/templates/${encodeURIComponent(id)}`);
    return url.toString();
}

/**
 * Keeps the template editor saved (stage 4c) with the same rules as a draft: created on the first
 * meaningful input, saved 3 s after the last change and by «Сохранить шаблон», never overwriting a
 * newer revision (409 → «Открыть сохранённую версию» / «Сохранить мои правки как копию»).
 * Saving a template sends nothing.
 */
export function useTemplatePersistence({ kind, opened, content, editable, warning, copyName }: {
    kind: MailTemplateKind
    opened: OpenedTemplate | null
    content: MailTemplateContent
    editable: boolean
    warning: string
    copyName: (name: string) => string
}): TemplatePersistence {
    const [name, setName] = useState(opened?.name ?? '');
    const key = useMemo(() => draftKey(name, content), [name, content]);
    const [state, setState] = useState<SaverState | null>(null);
    const [saver] = useState<DraftSaver>(() => createDraftSaver({
        initial: opened
            ? { id: opened.id, revision: opened.revision, key: draftKey(opened.name, opened.content), savedAt: opened.updatedAt, status: editable ? 'draft' : 'readonly' }
            : undefined,
        onChange: setState,
        save: async ({ id, revision, name: templateName, content: templateBody }) => {
            const res = await fetch(id ? `${API}/${encodeURIComponent(id)}` : API, {
                method: id ? 'PUT' : 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(id
                    ? { expectedRevision: revision, name: templateName, content: templateBody }
                    : { kind, name: templateName, content: templateBody }),
            });
            return outcomeOf(res, await res.json().catch(() => ({})) as Record<string, unknown>, id);
        },
    }));
    const current = state ?? saver.state();

    useEffect(() => {
        if (!editable) return;
        saver.update({ key, name: name.trim(), content, meaningful: templateMeaningful(content, name) });
    }, [content, editable, key, name, saver]);

    // A new template gets its own address once saved, so a reload or a copied link opens it.
    const currentId = current.id;
    useEffect(() => {
        if (!currentId) return;
        const next = templateUrl(currentId);
        if (next !== window.location.href) window.history.replaceState(window.history.state, '', next);
    }, [currentId]);

    const readonly = current.phase === 'readonly';
    const [leaving, setLeaving] = useState<string | null>(null);
    const unsaved = !readonly && current.phase !== 'empty' && (current.dirty || current.phase === 'saving');
    useUnsavedChangesWarning(unsaved && leaving === null, warning);
    useEffect(() => { if (leaving) window.location.assign(leaving); }, [leaving]);

    const openSaved = useCallback(() => { if (currentId) setLeaving(templateUrl(currentId)); }, [currentId]);
    const saveAsCopy = useCallback(async (): Promise<FlushResult> => {
        const copy = copyName(name);
        const result = await saver.saveAsCopy(copy);
        if (result.ok) setName(copy);
        return result;
    }, [copyName, name, saver]);

    return { state: current, name, setName, readonly, save: () => saver.flush(), saveAsCopy, openSaved };
}
