-- Claves de los avisos en Vault, generadas en el servidor.
--
-- La clave privada VAPID la genera la funcion "avisos" la primera vez que la
-- necesita y la guarda aqui; el token del reloj lo genera la base misma. Ninguna
-- pasa por la app, por el repositorio ni por nadie. Solo el service role puede
-- leerlas.

create or replace function avisos_secreto(p_nombre text) returns text
language sql security definer set search_path = public, pg_temp as $$
  select decrypted_secret from vault.decrypted_secrets where name = p_nombre;
$$;

-- Nunca pisa una clave existente: si dos llamadas compiten, gana la primera y
-- la otra vuelve a leer la guardada.
create or replace function avisos_guardar_secreto(p_nombre text, p_valor text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if exists (select 1 from vault.secrets where name = p_nombre) then return; end if;
  perform vault.create_secret(p_valor, p_nombre);
end;
$$;

revoke all on function avisos_secreto(text) from public, anon, authenticated;
revoke all on function avisos_guardar_secreto(text, text) from public, anon, authenticated;
grant execute on function avisos_secreto(text) to service_role;
grant execute on function avisos_guardar_secreto(text, text) to service_role;

-- Token del reloj (pg_cron -> funcion avisos)
select vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'avisos_token')
where not exists (select 1 from vault.secrets where name = 'avisos_token');
