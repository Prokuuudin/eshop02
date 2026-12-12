/**
 * Saving the mailing form as a draft (stage 4b, docs/tasks/email-marketing.md «Автосохранение»).
 * Framework-free so the timing rules are testable: the form hands over a snapshot after every
 * change; the saver saves it 3 s after the last change, or at once on «Сохранить черновик» and
 * before a send. One request at a time: changes made while a save is in flight go in the next one.
 * A response only moves the saved marker (id, revision, which snapshot was saved) — it never
 * writes content back into the form, so a late answer cannot overwrite newer edits. A newer
 * revision on the server (another tab or administrator) stops autosaving: nothing is overwritten.
 */
import type { MailHint } from './editor/mail-editor-model';

export const AUTOSAVE_DELAY_MS = 3000;

/** What the form would save: a comparison key and the request content. */
export type DraftSnapshot = {
    key: string
    name: string
    content: unknown
    /** Something worth keeping was entered; an empty form never creates a draft. */
    meaningful: boolean
};

export type SaveOutcome =
    | { ok: true; id: string; revision: number; updatedAt: string }
    | { ok: false; kind: 'conflict'; revision?: number; updatedAt?: string; updatedByName?: string }
    | { ok: false; kind: 'not_found' }
    | { ok: false; kind: 'not_editable'; status: string }
    | { ok: false; kind: 'error'; hint: MailHint };

export type SaveRequest = (input: { id: string | null; revision: number | null; name: string; content: unknown }) => Promise<SaveOutcome>;

export type SaverPhase =
    /** No draft yet and nothing worth saving. */
    | 'empty'
    | 'unsaved'
    | 'saving'
    | 'saved'
    /** The last save failed (network, server, content); the next change or «Повторить» tries again. */
    | 'error'
    /** A newer revision on the server: autosave stopped until the administrator chooses. */
    | 'conflict'
    /** The draft was deleted meanwhile. */
    | 'missing'
    /** Sending or sent: the form is read-only. */
    | 'readonly';

export type SaverState = {
    phase: SaverPhase
    id: string | null
    revision: number | null
    savedAt: string | null
    /** The form differs from the last saved snapshot. */
    dirty: boolean
    error: MailHint | null
    conflict: { revision?: number; updatedAt?: string; updatedByName?: string } | null
    /** The draft's status when read-only (sending, sent, partial, unknown). */
    status: string | null
};

export type FlushResult = { ok: true; id: string; revision: number } | { ok: false; hint: MailHint };

export type DraftSaver = {
    /** The form changed (or was first rendered). */
    update(snapshot: DraftSnapshot): void
    /** Saves now (manual save, before a send); resolves once the current form is saved or a save fails. */
    flush(): Promise<FlushResult>
    /** After a conflict or a deleted draft: the form becomes a new draft (a copy) named `name`. */
    saveAsCopy(name: string): Promise<FlushResult>
    /** A send is starting: autosave waits (a flush still saves). */
    beginSend(): void
    /** The send's result for the draft: `draft` = editable again at that revision, otherwise read-only. */
    settleSend(result: { status: string; revision?: number } | { conflict: SaverState['conflict'] } | { missing: true } | null): void
    state(): SaverState
    dispose(): void
};

type Options = {
    save: SaveRequest
    onChange: (state: SaverState) => void
    delay?: number
    /** An opened draft: its id, revision, status and the snapshot key of its saved content. */
    initial?: { id: string; revision: number; key: string; savedAt: string | null; status: string }
};

const BLOCKED: readonly SaverPhase[] = ['conflict', 'missing', 'readonly'];

export function createDraftSaver({ save, onChange, delay = AUTOSAVE_DELAY_MS, initial }: Options): DraftSaver {
    let id = initial?.id ?? null;
    let revision = initial?.revision ?? null;
    let savedKey: string | null = initial?.key ?? null;
    let savedAt = initial?.savedAt ?? null;
    let latest: DraftSnapshot | null = null;
    let phase: SaverPhase = initial ? (initial.status === 'draft' ? 'saved' : 'readonly') : 'empty';
    let status: string | null = initial && initial.status !== 'draft' ? initial.status : null;
    let error: MailHint | null = null;
    let conflict: SaverState['conflict'] = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let inflight: Promise<void> | null = null;
    let again = false;
    let force = false;
    let sending = false;
    let disposed = false;
    /** The name of the copy being created (saveAsCopy), sent instead of the form's name. */
    let copyName: string | null = null;

    const dirty = () => latest !== null && latest.key !== savedKey;
    const snapshotState = (): SaverState => ({ phase, id, revision, savedAt, dirty: dirty(), error, conflict, status });
    const emit = () => { if (!disposed) onChange(snapshotState()); };
    const clearTimer = () => { if (timer) { clearTimeout(timer); timer = null; } };
    const blocked = () => BLOCKED.includes(phase);
    /** The resting phase when nothing is in flight and nothing failed. */
    const restPhase = (): SaverPhase => {
        if (!dirty()) return id ? 'saved' : 'empty';
        if (!id && !latest?.meaningful) return 'empty';
        return 'unsaved';
    };

    const failWith = (outcome: Exclude<SaveOutcome, { ok: true }>) => {
        clearTimer();
        if (outcome.kind === 'conflict') {
            phase = 'conflict';
            conflict = { revision: outcome.revision, updatedAt: outcome.updatedAt, updatedByName: outcome.updatedByName };
        } else if (outcome.kind === 'not_found') {
            phase = 'missing';
        } else if (outcome.kind === 'not_editable') {
            phase = 'readonly';
            status = outcome.status;
        } else {
            phase = 'error';
            error = outcome.hint;
        }
    };

    const run = (): Promise<void> => {
        if (inflight) {
            again = true;
            return inflight;
        }
        inflight = (async () => {
            // Always continue asynchronously: a loop with nothing to save would otherwise finish
            // (and clear `inflight`) before `inflight` is even assigned, leaving it set for good.
            await Promise.resolve();
            try {
                do {
                    again = false;
                    const snapshot = latest;
                    if (!snapshot || blocked() || snapshot.key === savedKey) break;
                    if (!id && !snapshot.meaningful) break;
                    phase = 'saving';
                    error = null;
                    emit();
                    let outcome: SaveOutcome;
                    try {
                        outcome = await save({ id, revision, name: !id && copyName !== null ? copyName : snapshot.name, content: snapshot.content });
                    } catch {
                        outcome = { ok: false, kind: 'error', hint: { error: 'network' } };
                    }
                    if (disposed) return;
                    if (!outcome.ok) {
                        failWith(outcome);
                        break;
                    }
                    id = outcome.id;
                    revision = outcome.revision;
                    savedAt = outcome.updatedAt;
                    // Only what this request carried is saved; later edits stay dirty.
                    savedKey = snapshot.key;
                    phase = restPhase();
                } while (again || (force && dirty()));
            } finally {
                inflight = null;
                force = false;
                if (!disposed && !blocked() && phase !== 'error') phase = restPhase();
                emit();
            }
        })();
        return inflight;
    };

    const schedule = () => {
        clearTimer();
        timer = setTimeout(() => {
            timer = null;
            if (!sending) void run();
        }, delay);
    };

    const flush = async (): Promise<FlushResult> => {
        clearTimer();
        if (blocked()) {
            return { ok: false, hint: { error: phase === 'conflict' ? 'draft_conflict' : phase === 'missing' ? 'draft_not_found' : 'draft_not_editable' } };
        }
        force = true;
        if (phase === 'error') phase = restPhase();
        await run();
        if (inflight) await inflight;
        if (blocked()) return { ok: false, hint: { error: phase === 'conflict' ? 'draft_conflict' : phase === 'missing' ? 'draft_not_found' : 'draft_not_editable' } };
        if (phase === 'error') return { ok: false, hint: error ?? { error: 'network' } };
        if (!id || revision === null || dirty()) return { ok: false, hint: { error: 'draft_not_saved' } };
        return { ok: true, id, revision };
    };

    return {
        update(snapshot) {
            latest = snapshot;
            if (disposed) return;
            if (blocked() || sending) {
                emit();
                return;
            }
            if (!dirty()) {
                clearTimer();
                if (!inflight && phase !== 'error') phase = restPhase();
            } else if (!id && !snapshot.meaningful) {
                clearTimer();
                if (!inflight) phase = 'empty';
            } else {
                if (!inflight) phase = 'unsaved';
                schedule();
            }
            emit();
        },
        flush,
        async saveAsCopy(name) {
            if (phase !== 'conflict' && phase !== 'missing') return flush();
            copyName = name;
            id = null;
            revision = null;
            savedKey = null;
            conflict = null;
            phase = 'unsaved';
            if (latest) latest = { ...latest, meaningful: true };
            emit();
            try {
                return await flush();
            } finally {
                copyName = null;
            }
        },
        beginSend() {
            sending = true;
            clearTimer();
        },
        settleSend(result) {
            sending = false;
            if (result && 'conflict' in result) {
                phase = 'conflict';
                conflict = result.conflict;
            } else if (result && 'missing' in result) {
                phase = 'missing';
            } else if (result && result.status !== 'draft') {
                phase = 'readonly';
                status = result.status;
                if (result.revision !== undefined) revision = result.revision;
            } else {
                if (result?.revision !== undefined) revision = result.revision;
                if (!blocked()) phase = restPhase();
            }
            clearTimer();
            if (phase === 'unsaved') schedule();
            emit();
        },
        state: snapshotState,
        dispose() {
            disposed = true;
            clearTimer();
        },
    };
}
