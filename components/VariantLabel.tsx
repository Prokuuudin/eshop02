'use client';

import React from 'react';
import { useTranslation } from '@/lib/use-translation';
import { localizeVariantLabel } from '@/lib/variant-group-label';

/** The chosen options of a cart, order or invoice line; nothing for a product without options. */
export function VariantLabel({ label, className = '' }: { label: string | undefined; className?: string }): React.ReactElement | null {
    const { language } = useTranslation();
    if (!label) return null;
    return (
        <p className={`variant-label break-words text-xs font-normal text-muted-foreground ${className}`}>
            {localizeVariantLabel(label, language)}
        </p>
    );
}
