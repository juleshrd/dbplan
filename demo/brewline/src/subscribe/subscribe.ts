import { createClient } from '@supabase/supabase-js';

const supabase = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!);

export async function listPlans() {
  const { data } = await supabase.from('plans').select('*').eq('active', true);
  return data;
}

export async function subscribe(userId: string, planId: string, items: { coffeeId: string; grindId: string; quantity: number }[]) {
  const { data: customer } = await supabase
    .from('customers')
    .select('id')
    .eq('auth_user_id', userId)
    .single();

  const { data: subscription } = await supabase
    .from('subscriptions')
    .insert({ customer_id: customer!.id, plan_id: planId, status: 'active' })
    .select()
    .single();

  for (const item of items) {
    await supabase.from('subscription_items').insert({
      subscription_id: subscription!.id,
      coffee_id: item.coffeeId,
      grind_id: item.grindId,
      quantity: item.quantity,
    });
  }

  return subscription;
}
