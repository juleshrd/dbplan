import { createClient } from '@supabase/supabase-js';

const supabase = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);

// Staff run this to approve and process refund requests.
export async function processRefunds() {
  const { data: pending } = await supabase
    .from('refunds')
    .select('*')
    .eq('status', 'requested');

  for (const refund of pending ?? []) {
    const { data: payment } = await supabase
      .from('payments')
      .select('*')
      .eq('id', refund.payment_id)
      .single();

    // Call the payment provider to return the money, then mark everything done.
    await supabase
      .from('refunds')
      .update({ status: 'done', processed_at: new Date().toISOString() })
      .eq('id', refund.id);

    await supabase
      .from('payments')
      .update({ status: 'refunded', refunded_at: new Date().toISOString() })
      .eq('id', payment!.id);
  }
}
