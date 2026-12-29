import { createClient } from '@supabase/supabase-js';

const supabase = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!);

export async function listPayments(userId: string) {
  const { data: customer } = await supabase
    .from('customers')
    .select('id')
    .eq('auth_user_id', userId)
    .single();
  const { data } = await supabase
    .from('payments')
    .select('*')
    .eq('customer_id', customer!.id)
    .order('created_at', { ascending: false });
  return data;
}

export async function requestRefund(userId: string, paymentId: string, reason: string) {
  const { data: payment } = await supabase
    .from('payments')
    .select('*')
    .eq('id', paymentId)
    .single();
  await supabase.from('refunds').insert({
    payment_id: paymentId,
    amount_cents: payment!.amount_cents,
    reason,
    status: 'requested',
  });
}
