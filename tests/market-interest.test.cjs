const {test}=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs');
test('market signals use real same-currency history, thresholds and country without leaking identities',async()=>{
 const db=await require('./helpers/database.cjs').rebuild();try{
 await db.exec(`create schema cron;create function cron.schedule(text,text,text) returns bigint language sql as $$select 1::bigint$$;`);
 for(const f of ['20260919150425_admitad_official_collector.sql','20260927131742_commerce_metadata.sql','20260927202939_universal_search.sql','20260927204042_universal_search_variants.sql','20260928164505_market_interest.sql'])await db.exec(fs.readFileSync('supabase/migrations/'+f,'utf8'));
 await db.exec(`insert into public.deals(id,slug,name,price,currency,status,created_at,commerce) values
 (99001,'qa-one','Portable Monitor',80,'USD','active',now()-interval '10 days',null),
 (99002,'qa-two','Phone',50,'USD','active',now()-interval '10 days','{"markets":["FR"]}');
 insert into public.price_history(deal_id,price,currency,recorded_at) values(99001,100,'USD',now()-interval '2 days'),(99001,10000,'MUR',now()-interval '3 days');
 insert into private.search_demand(query,country,searches) values('portable monitor','MU',2);
 select private.refresh_market_interest();`);
 let r=(await db.query("select * from public.market_interest where country='MU' and deal_id=99001")).rows[0];assert.equal(r.signals.price_drop_pct,20);assert.equal(r.signals.dealbot_country_interest,false);assert.equal(r.priority,15);
 await db.exec("update private.search_demand set searches=3;select private.refresh_market_interest();");
 r=(await db.query("select * from public.market_interest where country='MU' and deal_id=99001")).rows[0];assert.equal(r.signals.dealbot_country_interest,true);assert.equal(r.priority,35);
 assert.equal((await db.query("select signals->>'dealbot_country_interest' as b from public.market_interest where country='FR' and deal_id=99001")).rows[0].b,'false');
 assert.equal((await db.query("select count(*) n from public.market_interest where country='MU' and deal_id=99002")).rows[0].n,0);
 assert.equal((await db.query("select priority from public.market_interest where country='FR' and deal_id=99002")).rows[0].priority,0);
 await db.exec('set role anon');await assert.rejects(db.exec('select private.refresh_market_interest()'),/permission denied/);await assert.rejects(db.exec('delete from public.market_interest'),/permission denied/);
 const pub=(await db.query("select signals from public.market_interest where country='MU'")).rows;assert(!JSON.stringify(pub).includes('user_id'));assert(!JSON.stringify(pub).includes('query'));
 await db.exec("reset role; update public.deals set status='draft' where id=99001;set role anon;");assert.equal((await db.query("select count(*) n from public.market_interest where deal_id=99001")).rows[0].n,0);
 }finally{await db.close();}
});
