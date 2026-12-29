import { createClient } from '@supabase/supabase-js';

const supabase = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!);

export async function checkout(customerId: string, addressId: string, items: { coffeeId: string; grindId: string; quantity: number }[]) {
  // Read the customer and their saved addresses.
  const { data: customer } = await supabase.from('customers').select('*').eq('id', customerId).single();
  const { data: address } = await supabase.from('addresses').select('*').eq('id', addressId).single();

  // Read the catalog to price the basket.
  const { data: coffees } = await supabase.from('coffees').select('*').in('id', items.map((i) => i.coffeeId));
  const { data: grinds } = await supabase.from('grinds').select('*');

  // Create the order.
  const totalCents = items.reduce((sum, i) => sum + 1200 * i.quantity, 0);
  const { data: order } = await supabase
    .from('orders')
    .insert({ customer_id: customerId, shipping_address_id: addressId, total_cents: totalCents, status: 'pending' })
    .select()
    .single();

  // Add one line per bag.
  for (const item of items) {
    await supabase.from('order_items').insert({
      order_id: order!.id,
      coffee_id: item.coffeeId,
      grind_id: item.grindId,
      quantity: item.quantity,
      unit_price_cents: 1200,
    });
  }

  // Start the payment.
  await supabase.from('payments').insert({
    order_id: order!.id,
    customer_id: customerId,
    amount_cents: totalCents,
    status: 'pending',
  });

  return order;
}
