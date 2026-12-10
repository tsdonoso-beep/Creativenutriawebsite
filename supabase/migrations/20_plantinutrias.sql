-- Plantinutrias: el riego de las plantas de la casa, y los ajustes de "Casa".
--
-- Las plantas se parecen a las tareas (algo que vuelve cada N dias), pero con
-- dos diferencias que justifican su propia tabla: la frecuencia cambia con la
-- temporada (el caucho se riega mas en verano) y cada una tiene su propia
-- instruccion ("sumergir en un bowl", "cambiar el agua del vasito").

-- La fecha de hoy en Lima. current_date es UTC: desde las 7 pm de Lima ya es
-- "manana" para la base, y una planta regada a esa hora quedaria con la fecha
-- del dia siguiente.
create or replace function hoy_lima() returns date
language sql stable set search_path = public, pg_temp as $$
  select (now() at time zone 'America/Lima')::date;
$$;

-- Ajustes de la casa. A diferencia de configuracion (que guarda tokens y solo
-- ve el backend), esto lo leen y lo cambian ellos desde la app.
create table if not exists ajustes_casa (
  id               int primary key default 1 check (id = 1),
  -- Meses de invierno, inclusive. Puede cruzar el año (p. ej. 11 a 2).
  invierno_desde   int not null default 6 check (invierno_desde between 1 and 12),
  invierno_hasta   int not null default 9 check (invierno_hasta between 1 and 12),
  -- Avisos: se usan cuando esten activos en el telefono (entrega 2).
  avisos_activos   boolean not null default true,
  avisos_horas     int[]   not null default '{8}'
    check (cardinality(avisos_horas) between 1 and 3
           and 0 <= all(avisos_horas) and 23 >= all(avisos_horas)),
  avisos_insistir  boolean not null default true,   -- repetir mientras siga atrasada
  avisos_plantas   boolean not null default true,
  avisos_servicios boolean not null default true,
  avisos_tareas    boolean not null default true,
  actualizado_en   timestamptz not null default now()
);
insert into ajustes_casa (id) values (1) on conflict (id) do nothing;

-- ¿Esa fecha cae en invierno, segun los meses configurados?
create or replace function es_invierno(d date) returns boolean
language sql stable set search_path = public, pg_temp as $$
  select case
    when a.invierno_desde <= a.invierno_hasta
      then extract(month from d)::int between a.invierno_desde and a.invierno_hasta
    else extract(month from d)::int >= a.invierno_desde
      or extract(month from d)::int <= a.invierno_hasta
  end
  from ajustes_casa a where a.id = 1;
$$;

create table if not exists plantas (
  id                  uuid primary key default gen_random_uuid(),
  nombre              text not null,
  especie             text,                         -- "orquídea", "caucho"
  accion              text not null default 'Regar', -- el verbo del boton
  cantidad            text,                         -- "¾ L"
  instruccion         text,                         -- como se hace
  nota                text,                         -- "o antes si las raices estan secas"
  frecuencia_dias     int  not null check (frecuencia_dias > 0),     -- verano (o todo el año)
  frecuencia_invierno int  check (frecuencia_invierno > 0),          -- null = igual que verano
  cantidad_invierno   text,                                          -- null = igual que verano
  ultimo_riego        date,
  ultimo_por          uuid references usuarios(id),
  activa              boolean not null default true,
  orden               int not null default 0,
  creada_en           timestamptz not null default now()
);

create table if not exists riegos (
  id         uuid primary key default gen_random_uuid(),
  planta_id  uuid not null references plantas(id) on delete cascade,
  usuario_id uuid references usuarios(id),
  fecha      date not null,
  creado_en  timestamptz not null default now()
);
create index if not exists idx_riegos_planta on riegos (planta_id, fecha desc);

alter table ajustes_casa enable row level security;
alter table plantas      enable row level security;
alter table riegos       enable row level security;

drop policy if exists leer_casa on ajustes_casa;
create policy leer_casa on ajustes_casa for select to authenticated using (es_de_la_casa());
drop policy if exists cambiar_casa on ajustes_casa;
create policy cambiar_casa on ajustes_casa for update to authenticated
  using (es_de_la_casa()) with check (es_de_la_casa());

drop policy if exists todo_casa on plantas;
create policy todo_casa on plantas for all to authenticated
  using (es_de_la_casa()) with check (es_de_la_casa());

-- El historial se escribe solo por regar_planta(); aqui solo se lee.
drop policy if exists leer_casa on riegos;
create policy leer_casa on riegos for select to authenticated using (es_de_la_casa());

/**
 * Registra un riego. Sin fecha, es hoy (en Lima). Con fecha anterior sirve
 * para anotar uno que se olvido marcar; nunca retrocede el ultimo riego si ya
 * habia uno mas reciente.
 */
create or replace function regar_planta(p_planta uuid, p_usuario uuid, p_fecha date default null)
returns plantas
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  f date := coalesce(p_fecha, hoy_lima());
  p plantas;
begin
  if not es_de_la_casa() then raise exception 'Sin acceso'; end if;
  if f > hoy_lima() then raise exception 'La fecha no puede ser futura'; end if;

  insert into riegos (planta_id, usuario_id, fecha) values (p_planta, p_usuario, f);

  update plantas set
    ultimo_riego = case when ultimo_riego is null or f >= ultimo_riego then f else ultimo_riego end,
    ultimo_por   = case when ultimo_riego is null or f >= ultimo_riego then p_usuario else ultimo_por end
  where id = p_planta
  returning * into p;
  if not found then raise exception 'Planta no encontrada'; end if;
  return p;
end;
$$;

revoke all on function regar_planta(uuid, uuid, date) from public, anon;
grant execute on function regar_planta(uuid, uuid, date) to authenticated;
revoke execute on function hoy_lima() from anon;
revoke execute on function es_invierno(date) from anon;

-- Cada planta con su frecuencia de la temporada actual y cuanto falta.
create or replace view v_plantas with (security_invoker = on) as
select
  p.id, p.nombre, p.especie, p.accion, p.instruccion, p.nota, p.orden,
  p.frecuencia_dias, p.frecuencia_invierno, p.cantidad, p.cantidad_invierno,
  t.inv                                                as es_invierno,
  f.frecuencia                                         as frecuencia_actual,
  case when t.inv then coalesce(p.cantidad_invierno, p.cantidad) else p.cantidad end
                                                       as cantidad_actual,
  p.ultimo_riego, p.ultimo_por,
  u.nombre                                             as ultimo_por_nombre,
  u.color                                              as ultimo_por_color,
  p.ultimo_riego + f.frecuencia                        as proxima_fecha,
  (p.ultimo_riego + f.frecuencia) - t.hoy              as dias_restantes,
  t.hoy - p.ultimo_riego                               as dias_desde
from plantas p
cross join lateral (select hoy_lima() as hoy, es_invierno(hoy_lima()) as inv) t
cross join lateral (select case when t.inv then coalesce(p.frecuencia_invierno, p.frecuencia_dias)
                                else p.frecuencia_dias end as frecuencia) f
left join usuarios u on u.id = p.ultimo_por
where p.activa;

revoke all on v_plantas from anon;
grant select on v_plantas to authenticated;

-- Las cinco plantinutrias. La fecha del ultimo riego la ponen ellos en la app.
insert into plantas (nombre, especie, accion, cantidad, instruccion, nota, frecuencia_dias, orden)
select * from (values
  ('Coco',      'Orquídea',      'Sumergir',     null,  'Sumergir en un bowl con agua', 'O antes, si las raíces se ven secas', 10, 1),
  ('Robert',    'Boa',           'Regar',        '¾ L', null,                           null,                                  10, 2),
  ('Lolo',      'Caucho',        'Regar',        '½ L', null,                           null,                                   7, 3),
  ('Bimba',     null,            'Regar',        null,  'Hasta que la tierra quede húmeda', null,                              10, 4),
  ('Pattinson', 'Bambú pequeño', 'Cambiar agua', null,  'Cambiar el agua de su vasito', null,                                   7, 5)
) as v(nombre, especie, accion, cantidad, instruccion, nota, frecuencia_dias, orden)
where not exists (select 1 from plantas);
