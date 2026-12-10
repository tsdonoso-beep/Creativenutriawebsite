-- Avisos al telefono (Web Push).
--
-- Cada telefono que activa los avisos deja aqui su suscripcion: la direccion
-- de su servicio de push (Apple, en un iPhone) y las claves para cifrarle los
-- mensajes. Nadie la lee desde la app: solo la funcion "avisos", con el
-- service role. Por eso la tabla no tiene politicas.

create table if not exists push_suscripciones (
  id          uuid primary key default gen_random_uuid(),
  usuario_id  uuid references usuarios(id),
  endpoint    text not null unique,
  p256dh      text not null,
  auth        text not null,
  dispositivo text,
  creada_en   timestamptz not null default now(),
  ultimo_ok   timestamptz,
  fallos      int not null default 0
);
alter table push_suscripciones enable row level security;

-- Una fila por (dia, hora) en que corrio el aviso: si el cron se dispara dos
-- veces en la misma hora, el segundo no vuelve a mandar nada.
create table if not exists avisos_corridas (
  fecha     date not null,
  hora      int  not null,
  enviados  int  not null default 0,
  detalle   jsonb,
  creada_en timestamptz not null default now(),
  primary key (fecha, hora)
);
alter table avisos_corridas enable row level security;

create or replace function guardar_suscripcion(
  p_usuario uuid, p_endpoint text, p_p256dh text, p_auth text, p_dispositivo text default null
) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not es_de_la_casa() then raise exception 'Sin acceso'; end if;
  if p_endpoint !~ '^https://' then raise exception 'Suscripcion invalida'; end if;
  insert into push_suscripciones (usuario_id, endpoint, p256dh, auth, dispositivo)
  values (p_usuario, p_endpoint, p_p256dh, p_auth, p_dispositivo)
  on conflict (endpoint) do update set
    usuario_id = excluded.usuario_id, p256dh = excluded.p256dh, auth = excluded.auth,
    dispositivo = excluded.dispositivo, fallos = 0;
end;
$$;

create or replace function borrar_suscripcion(p_endpoint text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not es_de_la_casa() then raise exception 'Sin acceso'; end if;
  delete from push_suscripciones where endpoint = p_endpoint;
end;
$$;

revoke all on function guardar_suscripcion(uuid, text, text, text, text) from public, anon;
revoke all on function borrar_suscripcion(text) from public, anon;
grant execute on function guardar_suscripcion(uuid, text, text, text, text) to authenticated;
grant execute on function borrar_suscripcion(text) to authenticated;

-- El reloj: pg_cron dispara cada hora y pg_net llama a la funcion. La funcion
-- decide si es una de las horas elegidas en Ajustes. El token compartido vive
-- en Vault (y como secreto de la funcion), nunca en este archivo.
create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;
