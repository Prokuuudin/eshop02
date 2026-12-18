'use client';

import { useRef, useState } from 'react';
import { Info } from 'lucide-react';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { useAdminLocale } from '@/lib/use-admin-locale';

/**
 * Explanation of a figure behind an info button. A Radix tooltip opens on hover and focus only, so
 * a tap is handled here. The button sits above the stretched link of a tile and never follows it.
 */
export default function InfoHint({ label, text }: { label: string; text: string }): React.ReactElement {
    const { l } = useAdminLocale();
    const [open, setOpen] = useState(false);
    const closeOnTap = useRef(false);

    return (
        <TooltipProvider>
            <Tooltip open={open} onOpenChange={setOpen}>
                <TooltipTrigger asChild>
                    <button
                        type="button"
                        aria-label={`${l('Пояснение', 'Explanation', 'Paskaidrojums')}: ${label}`}
                        onPointerDown={(e) => {
                            closeOnTap.current = open && e.pointerType === 'touch';
                        }}
                        onClick={(e) => {
                            // Keeps Radix from closing the tooltip on click.
                            e.preventDefault();
                            setOpen(!closeOnTap.current);
                            closeOnTap.current = false;
                        }}
                        className="relative z-10 -m-1.5 shrink-0 rounded-full p-1.5 text-muted-foreground transition-colors hover:text-foreground"
                    >
                        <Info aria-hidden="true" className="h-3.5 w-3.5" />
                    </button>
                </TooltipTrigger>
                <TooltipContent collisionPadding={12} className="text-left">
                    {text}
                </TooltipContent>
            </Tooltip>
        </TooltipProvider>
    );
}
