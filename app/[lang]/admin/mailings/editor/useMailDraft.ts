'use client';

import { useMemo, useRef, useState } from 'react';
import type { MailDocument } from '@/lib/mailings/document';
import { draftHasContent, emptyMailDocument, followSubjectAlt, subjectAlt, validateForSend, type MailDocumentUpdate } from './mail-editor-model';
import { useMailImages } from './useMailImages';

/**
 * The letter being written in the shared editor (subject + MailDocument), used by both scenarios.
 * `key` identifies the content: a send error is shown while the key it was about is current.
 */
function useMailDraftState(initial?: { subject: string; doc: MailDocument }) {
    const [subject, setSubjectState] = useState(initial?.subject ?? '');
    const [doc, setDocState] = useState<MailDocument>(() => initial?.doc ?? emptyMailDocument());
    // The draft last sent successfully, so leaving after a send does not ask.
    const [sentKey, setSentKey] = useState<string | null>(null);
    const images = useMailImages();

    // Image blocks whose description the administrator edited here: they no longer follow the subject.
    const editedAlts = useRef(new Set<string>());
    const setSubject = (value: string) => {
        const edited = editedAlts.current;
        setSubjectState(value);
        setDocState((current) => followSubjectAlt(current, subject, value, edited));
    };
    const markAltEdited = (id: string) => { editedAlts.current.add(id); };
    const imageAlt = subjectAlt(subject);
    const setDoc = (value: MailDocumentUpdate) => setDocState(value);
    // Empty preheader is left out of the document that is sent.
    const docForSend = useMemo<MailDocument>(() => {
        const { preheader, ...rest } = doc;
        return preheader?.trim() ? { ...rest, preheader: preheader.trim() } : rest;
    }, [doc]);
    const validation = useMemo(() => validateForSend(subject, docForSend), [subject, docForSend]);
    const key = useMemo(() => JSON.stringify([subject.trim(), docForSend]), [subject, docForSend]);
    // Unsent content: leaving the page asks first. An empty form or the letter just sent is not.
    const dirty = draftHasContent(subject, docForSend) && key !== sentKey;
    const markSent = () => setSentKey(key);

    return { subject, setSubject, doc, setDoc, docForSend, validation, images, dirty, markSent, key, imageAlt, markAltEdited };
}

export type MailDraft = ReturnType<typeof useMailDraftState>;

/** `initial`: the letter of an opened saved draft (stage 4b). */
export function useMailDraft(initial?: { subject: string; doc: MailDocument }): MailDraft {
    return useMailDraftState(initial);
}
