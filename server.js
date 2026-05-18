const express = require('express');
require('dotenv').config();
const bodyParser = require("body-parser");
const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);
const cors = require('cors');

/** Angular dev server (override with FRONTEND_URL in .env for production). */
const FRONTEND_URL = process.env.FRONTEND_URL || 'http://localhost:4200';
/** Stripe appends session_id; success page clears the cart. */
const defaultSuccessUrl = `${FRONTEND_URL}/payment/success?session_id={CHECKOUT_SESSION_ID}`;
/** Where users land if they abandon Checkout (matches your products route). */
const defaultCancelUrl = `${FRONTEND_URL}/products/mens-clothing`;

const app = express();
app.use(bodyParser.json());
app.use(cors());
app.use(express.json());

/** Resolve product image from Stripe line item + optional metadata fallback. */
function resolveLineItemImage(line, metadataItems = []) {
    const product = line.price?.product;
    if (typeof product === 'object' && product?.images?.length) {
        return product.images[0];
    }

    const description = line.description ?? '';
    const meta = metadataItems.find(
        (m) => m.name === description || description.includes(m.name) || m.name?.includes(description)
    );
    if (meta?.image) return meta.image;

    const byIndex = metadataItems[line.index ?? 0];
    return byIndex?.image ?? null;
}

function parseMetadataImages(session) {
    try {
        const raw = session.metadata?.item_images;
        return raw ? JSON.parse(raw) : [];
    } catch {
        return [];
    }
}

app.post('/api/payment/create-checkout-session/', async (req, res) => {
    const items = req.body.items;
    try {
        const itemImagesMeta = items.map((item) => {
            const url = Array.isArray(item.images) ? item.images[0] : item.images;
            return { name: item.name, image: url && String(url).startsWith('http') ? url : null };
        });

        const session = await stripe.checkout.sessions.create({
            payment_method_types: ['card'],
            mode: 'payment',
            line_items: items.map(item => {
                const imageUrl = Array.isArray(item.images) ? item.images[0] : item.images;
                const images =
                    imageUrl && String(imageUrl).startsWith('http') ? [imageUrl] : [];
                return {
                    price_data: {
                        currency: 'usd',
                        product_data: {
                            name: item.name,
                            description: item.description,
                            images,
                        },
                        unit_amount: Math.round(item.price * 100),
                    },
                    quantity: item.quantity,
                };
            }),
            metadata: {
                item_images: JSON.stringify(itemImagesMeta),
            },
            success_url: process.env.SUCCESS_URL || defaultSuccessUrl,
            cancel_url: process.env.CANCEL_URL || defaultCancelUrl,
        });
        console.log('[checkout] session created:', session.id);
        res.json({ url: session.url, sessionId: session.id });
    } catch (error) {
        console.error('[checkout] error:', error.message);
        res.status(500).json({ error: error.message });
    }
});

/** Verify payment after redirect; returns order summary for My Orders + dev logging. */
app.get('/api/payment/session/:sessionId', async (req, res) => {
    const { sessionId } = req.params;
    try {
        const session = await stripe.checkout.sessions.retrieve(sessionId);

        const lineItemsResponse = await stripe.checkout.sessions.listLineItems(sessionId, {
            limit: 100,
            expand: ['data.price.product'],
        });
        const lineItems = lineItemsResponse.data ?? [];
        const metadataItems = parseMetadataImages(session);

        console.log('[payment success] Stripe session:', {
            id: session.id,
            status: session.status,
            payment_status: session.payment_status,
            amount_total: session.amount_total,
            currency: session.currency,
            customer_email: session.customer_details?.email,
            line_item_count: lineItems.length,
            metadata_images: metadataItems,
        });

        const order = {
            id: session.id,
            sessionId: session.id,
            status: session.status,
            paymentStatus: session.payment_status,
            amountTotal: session.amount_total ?? 0,
            currency: session.currency ?? 'usd',
            customerEmail: session.customer_details?.email ?? null,
            createdAt: new Date((session.created ?? 0) * 1000).toISOString(),
            items: lineItems.map((line, index) => ({
                description: line.description,
                quantity: line.quantity ?? 0,
                amountTotal: line.amount_total ?? 0,
                currency: line.currency ?? session.currency ?? 'usd',
                image: resolveLineItemImage({ ...line, index }, metadataItems),
            })),
        };

        res.json({ order, session });
    } catch (error) {
        console.error('[payment session] invalid or failed:', sessionId, error.message);
        res.status(400).json({
            error: error.message,
            hint: 'Use session_id from the success URL (cs_test_...). Wrong/fake ids return this error.',
        });
    }
});

const port = process.env.PORT || 4242
app.listen(port, () => console.log(`Server running on port ${port}`))