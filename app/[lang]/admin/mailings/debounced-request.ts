/**
 * Runs a request after a pause. The returned function cancels it: the request is aborted and its
 * answer, should it still arrive, is dropped, so a late answer never replaces a newer one.
 */
export function debouncedRequest<T>(
    run: (signal: AbortSignal) => Promise<T>, delayMs: number, settle: (outcome: { value: T } | { error: unknown }) => void,
): () => void {
    const controller = new AbortController();
    const finish = (outcome: { value: T } | { error: unknown }) => { if (!controller.signal.aborted) settle(outcome); };
    const timer = setTimeout(() => {
        run(controller.signal).then((value) => finish({ value }), (error: unknown) => finish({ error }));
    }, delayMs);
    return () => { clearTimeout(timer); controller.abort(); };
}
