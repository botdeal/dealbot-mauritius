-- Public cache contains thresholded product signals only, never user/search records.
create table public.market_interest (
 country text not null, deal_id bigint not null references public.deals(id) on delete cascade,
 signals jsonb not null, priority integer not null, calculated_at timestamptz not null default now(),
 primary key(country,deal_id)
);
alter table public.market_interest enable row level security;
revoke all on public.market_interest from public,anon,authenticated;
grant select on public.market_interest to anon,authenticated;
grant all on public.market_interest to service_role;
create policy market_interest_public on public.market_interest for select to anon,authenticated using (
 exists(select 1 from public.deals d where d.id=deal_id and d.status='active' and (d.starts_at is null or d.starts_at<=now()) and (d.expires_at is null or d.expires_at>now()))
);
create function private.refresh_market_interest() returns void language plpgsql security invoker set search_path='' set statement_timeout='30s' as $$
begin
 perform pg_advisory_xact_lock(hashtextextended('market-interest-refresh',2026));
 delete from public.market_interest;
 insert into public.market_interest(country,deal_id,signals,priority)
 with favorites as (select deal_id,count(distinct user_id) n from public.favorites where created_at>=now()-interval '7 days' group by deal_id having count(distinct user_id)>=3),
 alerts as (select deal_id,count(distinct user_id) n from public.price_alerts where created_at>=now()-interval '7 days' and status::text in ('active','triggered') group by deal_id having count(distinct user_id)>=3),
 clicks as (select deal_id,count(distinct session_id) n from public.affiliate_clicks where clicked_at>=now()-interval '7 days' group by deal_id having count(distinct session_id)>=3),
 demand as (select query,country,least(20,sum(searches+clicked_searches*2))::int weight from private.search_demand where day>=current_date-7 group by query,country having sum(searches)>=3 order by sum(searches+clicked_searches*2) desc limit 30),
 signals as (
 select market.country,d.id,d.price,d.currency,
 exists(select 1 from demand q where q.country=market.country and to_tsvector('simple',public.dealbot_search_terms(d.name)) @@ plainto_tsquery('simple',q.query) and public.dealbot_query_variant_matches(d.name,q.query)) as local_interest,
 f.n is not null as saved, a.n is not null as alerted, c.n is not null as clicked,
 case when h.price>d.price and h.price>0 then round((h.price-d.price)*100/h.price,2) else null end as drop_pct,
 h.recorded_at as baseline_at,d.created_at>=now()-interval '7 days' as recent,
 coalesce(d.commerce->'markets' ? market.country,false) as market_confirmed
 from public.deals d cross join (values(''),('MU'),('FR'),('US'),('GB'),('CA')) market(country)
 left join favorites f on f.deal_id=d.id left join alerts a on a.deal_id=d.id left join clicks c on c.deal_id=d.id
 left join lateral (select price,recorded_at from public.price_history where deal_id=d.id and currency=d.currency and recorded_at>=now()-interval '7 days' and recorded_at<now()-interval '1 hour' order by recorded_at,id limit 1) h on true
 where d.status='active' and (d.starts_at is null or d.starts_at<=now()) and (d.expires_at is null or d.expires_at>now())
 and (market.country='' or d.commerce->'markets' is null or d.commerce->'markets' ? market.country)
 )
 select country,id,jsonb_build_object('dealbot_country_interest',local_interest,'saved_global',saved,'alerts_global',alerted,'clicks_global',clicked,'price',price,'currency',currency,'price_drop_pct',drop_pct,'price_baseline_at',case when drop_pct>0 then baseline_at else null end,'recently_added',recent,'market_confirmed',market_confirmed),
 (case when local_interest then 20 else 0 end)+(case when saved then 6 else 0 end)+(case when alerted then 6 else 0 end)+(case when clicked then 3 else 0 end)+least(15,coalesce(drop_pct::int,0))+(case when recent then 1 else 0 end)
 from signals;
end;$$;
revoke all on function private.refresh_market_interest() from public,anon,authenticated;
grant execute on function private.refresh_market_interest() to service_role;
select private.refresh_market_interest();
select cron.schedule('dealbot-market-interest','7 * * * *','select private.refresh_market_interest()');
