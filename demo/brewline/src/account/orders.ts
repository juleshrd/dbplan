import { createClient } from '@supabase/supabase-js';

const supabase = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!);

export async function listOrders(userId: string) {
  const { data: customer } = await supabase
    .from('customers')
    .select('id')
    .eq('auth_user_id', userId)
    .single();
  const { data: orders } = await supabase
    .from('orders')
    .select('*')
    .eq('customer_id', customer!.id)
    .order('placed_at', { ascending: false });
  return orders;
}

export async function getOrderDetails(orderId: string) {
  const { data: items } = await supabase
    .from('order_items')
    .select('*')
    .eq('order_id', orderId);
  const { data: shipment } = await supabase
    .from('shipments')
    .select('*')
    .eq('order_id', orderId)
    .single();
  return { items, shipment };
}

export async function getOrderSummary(userId: string) {
  const { data: customer } = await supabase
    .from('customers')
    .select('id')
    .eq('auth_user_id', userId)
    .single();
  const { data } = await supabase
    .from('customer_order_summary')
    .select('*')
    .eq('customer_id', customer!.id)
    .single();
  return data;
}
