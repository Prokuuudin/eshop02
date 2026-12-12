import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDraftSaver, type SaveOutcome, type SaveRequest, type SaverState } from './draft-saver';

const snap = (key: string, meaningful = true) => ({ key, name: '', content: { key }, meaningful });

/** A save request whose answers the test releases one by one. */
function controlledSave() {
    const calls: { input: Parameters<SaveRequest>[0]; resolve: (outcome: SaveOutcome) => void; reject: (error: unknown) => void }[] = [];
    const save: SaveRequest = (input) => new Promise((resolve, reject) => { calls.push({ input, resolve, reject }); });
    return { save, calls };
}

const tick = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };

describe('createDraftSaver', () => {
    let states: SaverState[];
    const onChange = (state: SaverState) => { states.push(state); };
    const last = () => states[states.length - 1];

    beforeEach(() => { vi.useFakeTimers(); states = []; });
    afterEach(() => { vi.useRealTimers(); });

    it('an empty form never creates a draft', async () => {
        const { save, calls } = controlledSave();
        const saver = createDraftSaver({ save, onChange });
        saver.update(snap('empty', false));
        await vi.advanceTimersByTimeAsync(10_000);
        expect(calls).toHaveLength(0);
        expect(last().phase).toBe('empty');
        expect(await saver.flush()).toEqual({ ok: false, hint: { error: 'draft_not_saved' } });
        expect(calls).toHaveLength(0);
    });

    it('autosaves 3 s after the last change, creating the draft once', async () => {
        const { save, calls } = controlledSave();
        const saver = createDraftSaver({ save, onChange });
        saver.update(snap('a'));
        await vi.advanceTimersByTimeAsync(2000);
        saver.update(snap('ab'));
        await vi.advanceTimersByTimeAsync(2999);
        expect(calls).toHaveLength(0);
        expect(last()).toMatchObject({ phase: 'unsaved', dirty: true });
        await vi.advanceTimersByTimeAsync(1);
        expect(calls).toHaveLength(1);
        expect(calls[0].input).toMatchObject({ id: null, revision: null, content: { key: 'ab' } });
        expect(last().phase).toBe('saving');
        calls[0].resolve({ ok: true, id: 'd1', revision: 1, updatedAt: '2026-12-12T10:00:00.000Z' });
        await tick();
        expect(last()).toMatchObject({ phase: 'saved', id: 'd1', revision: 1, dirty: false, savedAt: '2026-12-12T10:00:00.000Z' });
    });

    it('edits during a save go in the next request; the answer never marks newer edits saved', async () => {
        const { save, calls } = controlledSave();
        const saver = createDraftSaver({ save, onChange });
        saver.update(snap('v1'));
        await vi.advanceTimersByTimeAsync(3000);
        saver.update(snap('v2'));
        saver.update(snap('v3'));
        await vi.advanceTimersByTimeAsync(3000);
        expect(calls).toHaveLength(1);
        calls[0].resolve({ ok: true, id: 'd1', revision: 1, updatedAt: 't1' });
        await tick();
        // The timer fired while the first save was in flight: the newest snapshot follows at once.
        expect(calls).toHaveLength(2);
        expect(calls[1].input).toMatchObject({ id: 'd1', revision: 1, content: { key: 'v3' } });
        expect(last()).toMatchObject({ phase: 'saving', dirty: true });
        calls[1].resolve({ ok: true, id: 'd1', revision: 2, updatedAt: 't2' });
        await tick();
        expect(last()).toMatchObject({ phase: 'saved', revision: 2, dirty: false });
    });

    it('a change made while the save is in flight, before the timer, stays unsaved until its own save', async () => {
        const { save, calls } = controlledSave();
        const saver = createDraftSaver({ save, onChange });
        saver.update(snap('v1'));
        await vi.advanceTimersByTimeAsync(3000);
        saver.update(snap('v2'));
        calls[0].resolve({ ok: true, id: 'd1', revision: 1, updatedAt: 't1' });
        await tick();
        expect(last()).toMatchObject({ phase: 'unsaved', dirty: true, revision: 1 });
        await vi.advanceTimersByTimeAsync(3000);
        expect(calls[1].input.content).toEqual({ key: 'v2' });
    });

    it('flush saves at once and waits for the request in flight', async () => {
        const { save, calls } = controlledSave();
        const saver = createDraftSaver({ save, onChange });
        saver.update(snap('v1'));
        await vi.advanceTimersByTimeAsync(3000);
        saver.update(snap('v2'));
        const flushed = saver.flush();
        calls[0].resolve({ ok: true, id: 'd1', revision: 1, updatedAt: 't1' });
        await tick();
        expect(calls).toHaveLength(2);
        calls[1].resolve({ ok: true, id: 'd1', revision: 2, updatedAt: 't2' });
        expect(await flushed).toEqual({ ok: true, id: 'd1', revision: 2 });
    });

    it('a flush with nothing to save leaves autosave working (send of an already saved draft)', async () => {
        const { save, calls } = controlledSave();
        const saver = createDraftSaver({ save, onChange, initial: { id: 'd1', revision: 1, key: 'k', savedAt: null, status: 'draft' } });
        saver.update(snap('k'));
        saver.beginSend();
        expect(await saver.flush()).toEqual({ ok: true, id: 'd1', revision: 1 });
        expect(calls).toHaveLength(0);
        saver.settleSend(null);
        saver.update(snap('k2'));
        expect(last()).toMatchObject({ phase: 'unsaved', dirty: true });
        await vi.advanceTimersByTimeAsync(3000);
        expect(calls).toHaveLength(1);
        calls[0].resolve({ ok: true, id: 'd1', revision: 2, updatedAt: 't' });
        await tick();
        expect(last()).toMatchObject({ phase: 'saved', revision: 2 });
    });

    it('a network error keeps the changes unsaved; the next change or a retry saves them', async () => {
        const { save, calls } = controlledSave();
        const saver = createDraftSaver({ save, onChange });
        saver.update(snap('v1'));
        await vi.advanceTimersByTimeAsync(3000);
        calls[0].reject(new TypeError('Failed to fetch'));
        await tick();
        expect(last()).toMatchObject({ phase: 'error', dirty: true, error: { error: 'network' } });
        const retried = saver.flush();
        await tick();
        expect(calls).toHaveLength(2);
        calls[1].resolve({ ok: true, id: 'd1', revision: 1, updatedAt: 't1' });
        expect(await retried).toMatchObject({ ok: true });
        expect(last().phase).toBe('saved');
    });

    it('a conflict stops autosave and overwrites nothing; «save as a copy» creates a new draft', async () => {
        const { save, calls } = controlledSave();
        const saver = createDraftSaver({ save, onChange, initial: { id: 'd1', revision: 4, key: 'saved', savedAt: null, status: 'draft' } });
        saver.update(snap('saved'));
        expect(last().phase).toBe('saved');
        saver.update(snap('mine'));
        await vi.advanceTimersByTimeAsync(3000);
        calls[0].resolve({ ok: false, kind: 'conflict', revision: 5, updatedByName: 'Other Admin' });
        await tick();
        expect(last()).toMatchObject({ phase: 'conflict', conflict: { revision: 5, updatedByName: 'Other Admin' }, dirty: true });
        saver.update(snap('mine-more'));
        await vi.advanceTimersByTimeAsync(10_000);
        expect(calls).toHaveLength(1);
        expect(await saver.flush()).toEqual({ ok: false, hint: { error: 'draft_conflict' } });
        const copy = saver.saveAsCopy('Copy — mine');
        await tick();
        expect(calls[1].input).toMatchObject({ id: null, revision: null, name: 'Copy — mine', content: { key: 'mine-more' } });
        calls[1].resolve({ ok: true, id: 'd2', revision: 1, updatedAt: 't' });
        expect(await copy).toEqual({ ok: true, id: 'd2', revision: 1 });
        expect(last()).toMatchObject({ phase: 'saved', id: 'd2', conflict: null });
    });

    it('a draft sent or being sent elsewhere becomes read-only', async () => {
        const { save, calls } = controlledSave();
        const saver = createDraftSaver({ save, onChange, initial: { id: 'd1', revision: 1, key: 'k', savedAt: null, status: 'draft' } });
        saver.update(snap('k2'));
        await vi.advanceTimersByTimeAsync(3000);
        calls[0].resolve({ ok: false, kind: 'not_editable', status: 'sending' });
        await tick();
        expect(last()).toMatchObject({ phase: 'readonly', status: 'sending' });
    });

    it('opens a sent draft read-only and never saves it', async () => {
        const { save, calls } = controlledSave();
        const saver = createDraftSaver({ save, onChange, initial: { id: 'd1', revision: 3, key: 'k', savedAt: null, status: 'partial' } });
        saver.update(snap('other'));
        await vi.advanceTimersByTimeAsync(10_000);
        expect(calls).toHaveLength(0);
        expect(last()).toMatchObject({ phase: 'readonly', status: 'partial' });
    });

    it('a send waits for no autosave and ends read-only, or editable again when nothing was delivered', async () => {
        const { save, calls } = controlledSave();
        const saver = createDraftSaver({ save, onChange, initial: { id: 'd1', revision: 1, key: 'k', savedAt: null, status: 'draft' } });
        saver.update(snap('k'));
        saver.beginSend();
        saver.update(snap('k2'));
        await vi.advanceTimersByTimeAsync(10_000);
        expect(calls).toHaveLength(0);
        saver.settleSend({ status: 'draft', revision: 3 });
        expect(last()).toMatchObject({ phase: 'unsaved', revision: 3 });
        await vi.advanceTimersByTimeAsync(3000);
        expect(calls[0].input).toMatchObject({ id: 'd1', revision: 3 });
        calls[0].resolve({ ok: true, id: 'd1', revision: 4, updatedAt: 't' });
        await tick();
        saver.beginSend();
        saver.settleSend({ status: 'sent', revision: 6 });
        expect(last()).toMatchObject({ phase: 'readonly', status: 'sent', revision: 6 });
    });

    it('ignores answers after it is disposed', async () => {
        const { save, calls } = controlledSave();
        const saver = createDraftSaver({ save, onChange });
        saver.update(snap('v1'));
        await vi.advanceTimersByTimeAsync(3000);
        saver.dispose();
        const count = states.length;
        calls[0].resolve({ ok: true, id: 'd1', revision: 1, updatedAt: 't' });
        await tick();
        expect(states).toHaveLength(count);
    });
});
