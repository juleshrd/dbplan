import { createClient } from '@supabase/supabase-js';

const supabase = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!);

export async function listBatches() {
  const { data } = await supabase
    .from('roast_batches')
    .select('*')
    .order('roasted_on', { ascending: false });
  return data;
}

export async function logBatch(coffeeId: string, batchCode: string, kilograms: number) {
  const { data: coffee } = await supabase
    .from('coffees')
    .select('*')
    .eq('id', coffeeId)
    .single();
  await supabase.from('roast_batches').insert({
    coffee_id: coffeeId,
    batch_code: batchCode,
    roasted_on: new Date().toISOString().slice(0, 10),
    kilograms,
  });
  return coffee;
}
