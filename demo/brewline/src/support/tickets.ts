import { createClient } from '@supabase/supabase-js';

const supabase = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!);

export async function createTicket(userId: string, subject: string, orderId?: string) {
  const { data: customer } = await supabase
    .from('customers')
    .select('id')
    .eq('auth_user_id', userId)
    .single();
  await supabase.from('support_tickets').insert({
    customer_id: customer!.id,
    order_id: orderId ?? null,
    subject,
    status: 'open',
  });
}

export async function listMyTickets(userId: string) {
  const { data: customer } = await supabase
    .from('customers')
    .select('id')
    .eq('auth_user_id', userId)
    .single();
  const { data } = await supabase
    .from('support_tickets')
    .select('*')
    .eq('customer_id', customer!.id)
    .order('created_at', { ascending: false });
  return data;
}
