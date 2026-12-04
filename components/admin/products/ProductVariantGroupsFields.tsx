'use client';

import React, { useEffect, useRef, useState } from 'react';
import { useFormContext, useFieldArray, useWatch, Controller } from 'react-hook-form';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Textarea } from '@/components/ui/textarea';
import { AddProductFormValues } from './productFormSchema';
import { useAdminLocale } from '@/lib/use-admin-locale';

type LinkedChild = {
    id: string;
    title: string;
    sku: string | null;
    isActive: boolean;
    stock: number;
    variantParentId?: string | null;
};

const SEARCH_URL = '/api/admin/products/search';
const SKU_BATCH = 100;

async function fetchChildren(param: 'ids' | 'skus', values: string[]): Promise<LinkedChild[]> {
    const found: LinkedChild[] = [];
    for (let i = 0; i < values.length; i += SKU_BATCH) {
        const query = encodeURIComponent(values.slice(i, i + SKU_BATCH).join(','));
        const res = await fetch(`${SEARCH_URL}?${param}=${query}`);
        if (!res.ok) throw new Error(`search ${res.status}`);
        const body = await res.json() as { data?: { products?: LinkedChild[] } };
        found.push(...(body.data?.products ?? []));
    }
    return found;
}

/** Lines "SKU<TAB or ;>Shade name"; the SKU stands in for a missing name. */
function parseSkuLines(text: string): Array<{ sku: string; value: string }> {
    return text.split(/\r?\n/).map((line) => {
        const [sku = '', ...rest] = line.split(/[\t;]/);
        return { sku: sku.trim(), value: rest.join(' ').trim() || sku.trim() };
    }).filter((line) => line.sku);
}

const VariantOptionsFields: React.FC<{ groupIndex: number }> = ({ groupIndex }) => {
    const { l } = useAdminLocale();
    const { control, register, setValue, getValues } = useFormContext<AddProductFormValues>();
    const { fields, append, remove } = useFieldArray({
        control,
        name: `variantGroups.${groupIndex}.options`,
    });
    // The lookup is async: the row is found again by its field id, since rows can be removed meanwhile.
    const fieldIdsRef = useRef<string[]>([]);
    useEffect(() => { fieldIdsRef.current = fields.map((field) => field.id); }, [fields]);
    const options = useWatch({ control, name: `variantGroups.${groupIndex}.options` });
    const selfId = useWatch({ control, name: 'id' });
    const linked = (options ?? []).some((option) => !!option?.productId);

    const [children, setChildren] = useState<Record<string, LinkedChild>>({});
    const [skuDrafts, setSkuDrafts] = useState<Record<string, string>>({});
    const [skuErrors, setSkuErrors] = useState<Record<string, string>>({});
    const [bulkOpen, setBulkOpen] = useState(false);
    const [bulkText, setBulkText] = useState('');
    const [bulkRejected, setBulkRejected] = useState<string[]>([]);
    const [bulkBusy, setBulkBusy] = useState(false);

    // Confirmation (title, stock, visibility) for options already linked when the form opened.
    const unresolvedIds = [...new Set((options ?? []).map((option) => option?.productId).filter((id): id is string => !!id && !children[id]))].join(',');
    useEffect(() => {
        if (!unresolvedIds) return;
        let cancelled = false;
        fetchChildren('ids', unresolvedIds.split(','))
            .then((found) => {
                if (!cancelled) setChildren((prev) => ({ ...prev, ...Object.fromEntries(found.map((child) => [child.id, child])) }));
            })
            .catch(() => undefined);
        return () => { cancelled = true; };
    }, [unresolvedIds]);

    const takenElsewhere = (child: LinkedChild) => !!child.variantParentId && child.variantParentId !== selfId;
    const lookupFailedText = l('Ошибка поиска SKU', 'SKU lookup failed', 'SKU meklēšanas kļūda');

    /** The single free match for a SKU, or the reason it cannot be linked to this group. */
    const resolveSku = (sku: string, found: LinkedChild[], usedIds: Set<string>): LinkedChild | string => {
        const matches = found.filter((child) => child.sku?.trim().toLowerCase() === sku.toLowerCase());
        if (matches.length === 0) return `${sku}: ${l('SKU не найден', 'SKU not found', 'SKU nav atrasts')}`;
        if (matches.length > 1) return `${sku}: ${l('несколько товаров с этим SKU', 'several products share this SKU', 'vairākām precēm ir šis SKU')}`;
        const [child] = matches;
        if (takenElsewhere(child)) return `${sku}: ${l('уже привязан к другому товару', 'already linked to another product', 'jau piesaistīts citai precei')}`;
        if (usedIds.has(child.id)) return `${sku}: ${l('уже в списке', 'already in the list', 'jau sarakstā')}`;
        return child;
    };

    const markGroupLinked = () => setValue(`variantGroups.${groupIndex}.required`, true, { shouldDirty: true });

    const linkOptionBySku = async (fieldId: string) => {
        const sku = skuDrafts[fieldId]?.trim();
        if (!sku) return;
        try {
            const found = await fetchChildren('skus', [sku]);
            const idx = fieldIdsRef.current.indexOf(fieldId);
            if (idx < 0) return;
            const current = getValues(`variantGroups.${groupIndex}.options`) ?? [];
            const usedIds = new Set(current.filter((_, i) => i !== idx).map((option) => option?.productId).filter((id): id is string => !!id));
            const result = resolveSku(sku, found, usedIds);
            if (typeof result === 'string') {
                setSkuErrors((prev) => ({ ...prev, [fieldId]: result }));
                return;
            }
            setChildren((prev) => ({ ...prev, [result.id]: result }));
            setValue(`variantGroups.${groupIndex}.options.${idx}.productId`, result.id, { shouldDirty: true });
            markGroupLinked();
            setSkuDrafts(({ [fieldId]: _done, ...rest }) => rest);
            setSkuErrors(({ [fieldId]: _done, ...rest }) => rest);
        } catch {
            setSkuErrors((prev) => ({ ...prev, [fieldId]: lookupFailedText }));
        }
    };

    const addBySku = async () => {
        const lines = parseSkuLines(bulkText);
        if (lines.length === 0) return;
        setBulkBusy(true);
        try {
            const found = await fetchChildren('skus', [...new Set(lines.map((line) => line.sku))]);
            const current = getValues(`variantGroups.${groupIndex}.options`) ?? [];
            const usedIds = new Set(current.map((option) => option?.productId).filter((id): id is string => !!id));
            const rejected: string[] = [];
            const added: Array<{ value: string; productId: string }> = [];
            for (const line of lines) {
                const result = resolveSku(line.sku, found, usedIds);
                if (typeof result === 'string') rejected.push(result);
                else {
                    usedIds.add(result.id);
                    added.push({ value: line.value, productId: result.id });
                }
            }
            if (added.length > 0) {
                setChildren((prev) => ({ ...prev, ...Object.fromEntries(found.map((child) => [child.id, child])) }));
                append(added);
                markGroupLinked();
            }
            setBulkRejected(rejected);
            setBulkText('');
        } catch {
            setBulkRejected([lookupFailedText]);
        } finally {
            setBulkBusy(false);
        }
    };

    return (
        <div className="variant-groups__options flex flex-col gap-2 mt-2 pl-4 border-l border-border">
            {fields.map((field, idx) => {
                const productId = options?.[idx]?.productId;
                const child = productId ? children[productId] : undefined;
                return (
                    <div key={field.id} className="variant-groups__option flex gap-2 items-center flex-wrap">
                        <Input
                            className="w-40"
                            placeholder={l('Значение (напр.: A-11)', 'Value (e.g. A-11)', 'Vērtība (piem., A-11)')}
                            {...register(`variantGroups.${groupIndex}.options.${idx}.value`)}
                        />
                        {linked ? (
                            <>
                                <Input
                                    className="variant-groups__sku w-36"
                                    aria-label="SKU"
                                    placeholder="SKU"
                                    value={skuDrafts[field.id] ?? child?.sku ?? ''}
                                    onChange={(event) => setSkuDrafts((prev) => ({ ...prev, [field.id]: event.target.value }))}
                                    onBlur={() => void linkOptionBySku(field.id)}
                                    onKeyDown={(event) => {
                                        if (event.key !== 'Enter') return;
                                        event.preventDefault();
                                        void linkOptionBySku(field.id);
                                    }}
                                />
                                <span className={`variant-groups__child text-sm ${skuErrors[field.id] ? 'text-destructive' : 'text-muted-foreground'}`}>
                                    {skuErrors[field.id] ?? (child
                                        ? `${child.title} · ${l('остаток', 'stock', 'atlikums')} ${child.stock}${child.isActive ? '' : ` · ${l('скрыт', 'hidden', 'paslēpts')}`}`
                                        : productId ? '…' : l('Укажите SKU', 'Enter a SKU', 'Norādiet SKU'))}
                                </span>
                            </>
                        ) : (
                            <Input
                                className="w-40"
                                type="number"
                                step="0.01"
                                placeholder={l('Надбавка к цене, €', 'Price adjustment, €', 'Cenas piemaksa, €')}
                                {...register(`variantGroups.${groupIndex}.options.${idx}.priceAdjustment`, { valueAsNumber: true })}
                            />
                        )}
                        <Input
                            className="flex-1 min-w-48"
                            placeholder={l('URL картинки опции', 'Option image URL', 'Opcijas attēla URL')}
                            {...register(`variantGroups.${groupIndex}.options.${idx}.image`)}
                        />
                        <label htmlFor={`variant-${groupIndex}-option-${idx}-preselected`} className="flex items-center gap-1.5 cursor-pointer text-sm whitespace-nowrap">
                            <Controller
                                control={control}
                                name={`variantGroups.${groupIndex}.options.${idx}.preselected`}
                                render={({ field: checkboxField }) => (
                                    <Checkbox
                                        id={`variant-${groupIndex}-option-${idx}-preselected`}
                                        checked={checkboxField.value ?? false}
                                        onCheckedChange={checkboxField.onChange}
                                    />
                                )}
                            />
                            {l('По умолчанию', 'Default', 'Noklusējums')}
                        </label>
                        <Button type="button" variant="destructive" size="sm" onClick={() => remove(idx)}>
                            ✕
                        </Button>
                    </div>
                );
            })}
            <div className="variant-groups__actions flex gap-2 flex-wrap">
                <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="self-start"
                    onClick={() => append({ value: '', priceAdjustment: undefined })}
                >
                    + {l('Добавить значение', 'Add value', 'Pievienot vērtību')}
                </Button>
                <Button type="button" variant="outline" size="sm" className="self-start" onClick={() => setBulkOpen((open) => !open)}>
                    + {l('Добавить по SKU', 'Add by SKU', 'Pievienot pēc SKU')}
                </Button>
            </div>
            {bulkOpen && (
                <div className="variant-groups__bulk flex flex-col gap-2">
                    <Textarea
                        className="variant-groups__bulk-input font-mono"
                        rows={5}
                        aria-label={l('SKU и названия оттенков', 'SKUs and shade names', 'SKU un toņu nosaukumi')}
                        placeholder={l('SKU<TAB или ;>Название оттенка — по строке на опцию', 'SKU<TAB or ;>Shade name — one option per line', 'SKU<TAB vai ;>Toņa nosaukums — pa rindai katrai opcijai')}
                        value={bulkText}
                        onChange={(event) => setBulkText(event.target.value)}
                    />
                    <Button type="button" size="sm" className="self-start" disabled={bulkBusy || !bulkText.trim()} onClick={() => void addBySku()}>
                        {l('Найти и добавить', 'Find and add', 'Atrast un pievienot')}
                    </Button>
                    {bulkRejected.length > 0 && (
                        <ul className="variant-groups__rejected text-sm text-destructive list-disc pl-5">
                            {bulkRejected.map((entry, index) => <li key={`${index}-${entry}`}>{entry}</li>)}
                        </ul>
                    )}
                </div>
            )}
        </div>
    );
};

const ProductVariantGroupsFields: React.FC = () => {
    const { l } = useAdminLocale();
    const { control, register } = useFormContext<AddProductFormValues>();
    const { fields, append, remove } = useFieldArray({ control, name: 'variantGroups' });

    return (
        <div className="variant-groups add-product__section add-product__section--variants">
            <h2 className="add-product__section-title">{l('Варианты (цвет / комплектация)', 'Variants (color / configuration)', 'Varianti (krāsa / komplektācija)')}</h2>
            <div className="flex flex-col gap-4">
                {fields.map((field, idx) => (
                    <div key={field.id} className="border border-border rounded-lg p-3">
                        <div className="flex gap-2 items-center">
                            <Input
                                placeholder={l('Название группы (напр.: Номер цвета)', 'Group name (e.g. Color number)', 'Grupas nosaukums (piem., Krāsas numurs)')}
                                {...register(`variantGroups.${idx}.name`)}
                            />
                            <label htmlFor={`variant-${idx}-required`} className="flex items-center gap-2 cursor-pointer text-sm whitespace-nowrap">
                                <Controller
                                    control={control}
                                    name={`variantGroups.${idx}.required`}
                                    render={({ field: checkboxField }) => (
                                        <Checkbox
                                            id={`variant-${idx}-required`}
                                            checked={checkboxField.value}
                                            onCheckedChange={checkboxField.onChange}
                                        />
                                    )}
                                />
                                {l('Обязательно', 'Required', 'Obligāti')}
                            </label>
                            <label htmlFor={`variant-${idx}-image-squares`} className="flex items-center gap-2 cursor-pointer text-sm whitespace-nowrap">
                                <Controller
                                    control={control}
                                    name={`variantGroups.${idx}.displayType`}
                                    render={({ field: displayField }) => (
                                        <Checkbox
                                            id={`variant-${idx}-image-squares`}
                                            checked={displayField.value === 'imageSquares'}
                                            onCheckedChange={(checked) =>
                                                displayField.onChange(checked ? 'imageSquares' : undefined)
                                            }
                                        />
                                    )}
                                />
                                {l('Плитки с картинками', 'Image tiles', 'Attēlu flīzes')}
                            </label>
                            <Button type="button" variant="destructive" size="sm" onClick={() => remove(idx)}>
                                ✕ {l('Удалить группу', 'Delete group', 'Dzēst grupu')}
                            </Button>
                        </div>
                        <VariantOptionsFields groupIndex={idx} />
                    </div>
                ))}
                <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="add-product__option-add"
                    onClick={() => append({ name: '', required: false, options: [] })}
                >
                    + {l('Добавить группу вариантов', 'Add variant group', 'Pievienot variantu grupu')}
                </Button>
            </div>
        </div>
    );
};

export default ProductVariantGroupsFields;
