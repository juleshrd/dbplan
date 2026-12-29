import { createClient } from '@supabase/supabase-js';

const supabase = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!);

export async function listAddresses(userId: string) {
  const { data: customer } = await supabase
    .from('customers')
    .select('id')
    .eq('auth_user_id', userId)
    .single();
  const { data } = await supabase
    .from('addresses')
    .select('*')
    .eq('customer_id', customer!.id);
  return data;
}

export async function addAddress(userId: string, line1: string, city: string, postalCode: string) {
  const { data: customer } = await supabase
    .from('customers')
    .select('id')
    .eq('auth_user_id', userId)
    .single();
  await supabase.from('addresses').insert({
    customer_id: customer!.id,
    line1,
    city,
    postal_code: postalCode,
  });
}

export async function deleteAddress(addressId: string) {
  await supabase.from('addresses').delete().eq('id', addressId);
}
