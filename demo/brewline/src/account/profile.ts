import { createClient } from '@supabase/supabase-js';

const supabase = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!);

export async function getProfile(userId: string) {
  const { data: customer } = await supabase
    .from('customers')
    .select('*')
    .eq('auth_user_id', userId)
    .single();
  const { data: taste } = await supabase
    .from('tastes')
    .select('*')
    .eq('customer_id', customer!.id)
    .single();
  return { customer, taste };
}

export async function updateProfile(userId: string, fullName: string, phone: string) {
  await supabase
    .from('customers')
    .update({ full_name: fullName, phone })
    .eq('auth_user_id', userId);
}

export async function saveTaste(userId: string, roastLevel: string, notes: string) {
  const { data: customer } = await supabase
    .from('customers')
    .select('id')
    .eq('auth_user_id', userId)
    .single();
  await supabase
    .from('tastes')
    .upsert({ customer_id: customer!.id, roast_level: roastLevel, notes });
}
