-- El reloj de los avisos: cada hora en punto la base llama a la funcion
-- "avisos". La funcion decide si es una de las horas elegidas en Ajustes de
-- Casa (en hora de Lima) y si ya corrio esa hora. El token sale de Vault en el
-- momento de la llamada; no queda escrito en ninguna parte.

select cron.unschedule('avisos-casa') where exists (select 1 from cron.job where jobname = 'avisos-casa');

select cron.schedule('avisos-casa', '0 * * * *', $job$
  select net.http_post(
    url := 'https://npswlvlwrqjxgblolrxi.supabase.co/functions/v1/avisos',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'x-avisos-token', (select decrypted_secret from vault.decrypted_secrets where name = 'avisos_token')),
    body := '{}'::jsonb,
    timeout_milliseconds := 30000);
$job$);
