import { createClient } from '@supabase/supabase-js';

const supabase = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);

// Runs every hour. Finds subscriptions whose next charge is due, creates an
// order and a delivery for each, and charges the saved card.
export async function renewSubscriptions() {
  const today = new Date().toISOString();

  const { data: due } = await supabase
    .from('subscriptions')
    .select('*')
    .eq('status', 'active')
    .lte('next_charge_at', today);

  for (const sub of due ?? []) {
    const { data: items } = await supabase
      .from('subscription_items')
      .select('*')
      .eq('subscription_id', sub.id);

    const { data: plan } = await supabase
      .from('plans')
      .select('*')
      .eq('id', sub.plan_id)
      .single();

    const { data: order } = await supabase
      .from('orders')
      .insert({
        customer_id: sub.customer_id,
        subscription_id: sub.id,
        total_cents: plan!.price_cents,
        status: 'pending',
      })
      .select()
      .single();

    const { data: addresses } = await supabase
      .from('addresses')
      .select('*')
      .eq('customer_id', sub.customer_id)
      .limit(1);

    await supabase.from('deliveries').insert({
      subscription_id: sub.id,
      address_id: addresses![0].id,
      order_id: order!.id,
      customer_id: sub.customer_id,
      scheduled_for: new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10),
      status: 'scheduled',
    });

    await supabase.from('payments').insert({
      order_id: order!.id,
      customer_id: sub.customer_id,
      amount_cents: plan!.price_cents,
      status: 'pending',
    });

    await supabase
      .from('subscriptions')
      .update({ next_charge_at: new Date(Date.now() + 30 * 86400000).toISOString() })
      .eq('id', sub.id);
  }
}
