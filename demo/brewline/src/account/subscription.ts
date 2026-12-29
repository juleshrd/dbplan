import { createClient } from '@supabase/supabase-js';

const supabase = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!);

export async function getSubscription(userId: string) {
  const { data: customer } = await supabase
    .from('customers')
    .select('id')
    .eq('auth_user_id', userId)
    .single();
  const { data: subscription } = await supabase
    .from('subscriptions')
    .select('*')
    .eq('customer_id', customer!.id)
    .eq('status', 'active')
    .single();
  const { data: deliveries } = await supabase
    .from('deliveries')
    .select('*')
    .eq('subscription_id', subscription!.id)
    .order('scheduled_for', { ascending: false });
  return { subscription, deliveries };
}

export async function cancelSubscription(subscriptionId: string) {
  await supabase
    .from('subscriptions')
    .update({ status: 'canceled', canceled_at: new Date().toISOString() })
    .eq('id', subscriptionId);
}
