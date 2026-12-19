import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCheckoutOrder, checkoutOrderFailureMessage } from './checkout-order-api';
import ru from '@/data/translations/ru/checkout';
import en from '@/data/translations/en/checkout';
import lv from '@/data/translations/lv/checkout';

afterEach(() => vi.unstubAllGlobals());

describe('createCheckoutOrder', () => {
    it.each([
        ['ru', ru, 'Оформление заказов временно недоступно'],
        ['en', en, 'Checkout is temporarily unavailable'],
        ['lv', lv, 'Pasūtījumu noformēšana īslaicīgi nav pieejama'],
    ])('shows a localized maintenance message for 503 in %s', async (_locale, messages, expected) => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 503, json: async () => ({ error: 'checkout_maintenance' }) }));
        const result = await createCheckoutOrder({ createdAt: new Date(), total: 25 }, null);
        expect(result).toEqual({ ok: false, reason: 'checkout_maintenance' });
        if (!result.ok && result.reason !== 'order_total_changed') expect(checkoutOrderFailureMessage(result.reason, key => (messages as Record<string, string>)[key])).toContain(expected);
    });

    it.each([
        ['ru', ru, 'не выбран вариант'],
        ['en', en, 'no option chosen'],
        ['lv', lv, 'nav izvēlēts variants'],
    ])('explains a refused variant in %s', async (_locale, messages, expected) => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 400, json: async () => ({ error: 'invalid_variant', items: ['p1'] }) }));
        const result = await createCheckoutOrder({ createdAt: new Date(), total: 25 }, null);
        expect(result).toEqual({ ok: false, reason: 'invalid_variant' });
        if (!result.ok && result.reason !== 'order_total_changed') expect(checkoutOrderFailureMessage(result.reason, key => (messages as Record<string, string>)[key])).toContain(expected);
    });

    it('rejects a response without canonical server totals', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({ orderId: '1001' }) }));
        await expect(createCheckoutOrder({ createdAt: new Date(), total: 0.01 }, null)).resolves.toEqual({ ok: false, reason: 'invalid_response' });
    });

    it.each([60, 70, 100, 59, 69, 54, 68])('uses server total %s even when browser preview is different', async total => {
        const canonical = { id: '1001', subtotal: 60, discount: 5, delivery: 10, bonusSpent: 100, total, items: [] };
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({ orderId: '1001', order: canonical }) }));
        const result = await createCheckoutOrder({ createdAt: new Date(), total: 0.01 }, null);
        expect(result).toMatchObject({ ok: true, order: canonical });
    });
    it('serializes the creation date and returns the server order id', async () => {
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({ orderId: 1042, order: { id: '1042', total: 69, items: [] } }),
        });
        vi.stubGlobal('fetch', fetchMock);
        const createdAt = new Date('2026-08-30T10:00:00.000Z');

        await expect(createCheckoutOrder({ id: 'browser-order-7', createdAt, total: 25 }, 'token')).resolves.toEqual({
            ok: true,
            orderId: '1042',
            order: { id: '1042', total: 69, items: [] },
        });
        expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
            order: { id: 'browser-order-7', createdAt: createdAt.toISOString(), total: 25 },
            turnstileToken: 'token',
        });
        expect(fetchMock.mock.calls[0][1].headers['Idempotency-Key']).toMatch(/^checkout-/);
    });

    it('preserves the insufficient-stock failure reason', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
            ok: false,
            json: async () => ({ error: 'insufficient_stock' }),
        }));

        await expect(createCheckoutOrder({ createdAt: new Date() }, null)).resolves.toEqual({
            ok: false,
            reason: 'insufficient_stock',
        });
    });

    it('passes on the new total when the order costs something else now', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 409, json: async () => ({ error: 'order_total_changed', total: 38, discount: 0 }) }));
        await expect(createCheckoutOrder({ createdAt: new Date(), expectedTotal: 30 }, null)).resolves.toEqual({
            ok: false, reason: 'order_total_changed', total: 38,
        });
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 409, json: async () => ({ error: 'order_total_changed' }) }));
        await expect(createCheckoutOrder({ createdAt: new Date(), expectedTotal: 31 }, null)).resolves.toEqual({ ok: false, reason: 'server' });
    });

    it('reports a payment gateway failure so checkout can suggest another payment method', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
            ok: false,
            json: async () => ({ error: 'payment_gateway_error' }),
        }));
        await expect(createCheckoutOrder({ createdAt: new Date() }, null)).resolves.toEqual({
            ok: false,
            reason: 'payment_gateway_error',
        });
    });

    it('returns a network failure when fetch rejects', async () => {
        vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));

        await expect(createCheckoutOrder({ createdAt: new Date() }, null)).resolves.toEqual({
            ok: false,
            reason: 'network',
        });
    });

    it('reuses the same key when retrying after an ambiguous network failure', async () => {
        const fetchMock = vi.fn()
            .mockRejectedValueOnce(new Error('connection lost after send'))
            .mockResolvedValueOnce({ ok: true, json: async () => ({ orderId: '1043', order: { id: '1043', total: 25, items: [] } }) });
        vi.stubGlobal('fetch', fetchMock);
        const first = { createdAt: new Date('2026-08-30T10:00:00Z'), total: 25, items: [{ id: 'p1', quantity: 1 }] };
        const retry = { ...first, createdAt: new Date('2026-08-30T10:01:00Z') };

        await expect(createCheckoutOrder(first, 'token-a')).resolves.toMatchObject({ reason: 'network' });
        await expect(createCheckoutOrder(retry, 'token-b')).resolves.toMatchObject({ ok: true, orderId: '1043' });
        expect(fetchMock.mock.calls[0][1].headers['Idempotency-Key'])
            .toBe(fetchMock.mock.calls[1][1].headers['Idempotency-Key']);
    });
});
