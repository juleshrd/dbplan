import { createClient } from '@supabase/supabase-js';

const supabase = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);

// Stripe sends a webhook when a payment succeeds or fails.
export async function handleWebhook(event: { type: string; data: { object: { metadata: { order_id: string } } } }) {
  const orderId = event.data.object.metadata.order_id;

  if (event.type === 'payment_intent.succeeded') {
    await supabase
      .from('payments')
      .update({ status: 'succeeded', paid_at: new Date().toISOString() })
      .eq('order_id', orderId);
    await supabase
      .from('orders')
      .update({ status: 'paid' })
      .eq('id', orderId);
  }

  if (event.type === 'payment_intent.payment_failed') {
    await supabase
      .from('payments')
      .update({ status: 'failed' })
      .eq('order_id', orderId);
  }
}
