// One OddsPapi monthly allowance shared by MLBB, Dota 2 and EuroLeague. /v4/account (never counted) gives the limit and the
// requests used inside subscriptions[]; a plan we cannot read means no counted call at all. Each game may use its share of
// the allowance, released evenly over the month, so one game can never spend another game's requests or the whole month early.
export const SHARE = { mlbb: 0.28, dota2: 0.28, euroleague: 0.38 }; // the last 6% stays unused
export function planOf(acct) {
  const subs = (acct?.subscriptions || []).filter((s) => s && s.is_active !== false), s = subs.find((x) => x.subscription_id === acct.current_subscription_id) || subs[0] || acct || {};
  const limit = Number(s.request_limit ?? s.requestLimit), used = Number(s.request_count ?? s.requestCount);
  return Number.isFinite(limit) && limit > 0 && Number.isFinite(used) ? { limit, used } : null;
}
// how many counted calls this game may make now. meta.month = { m: "2027-01", calls } is this game's own count
export function allowance(game, plan, meta, now = Date.now()) {
  if (!plan) return 0; const d = new Date(now), m = d.toISOString().slice(0, 7), days = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  if (meta.month?.m !== m) meta.month = { m, calls: 0 };
  const share = Math.floor(plan.limit * SHARE[game]), released = Math.min(share, Math.ceil(share * d.getUTCDate() / days) + 2); // +2: room for the first lookups of the month
  return Math.max(0, Math.min(released - meta.month.calls, plan.limit - plan.used - 1));
}
