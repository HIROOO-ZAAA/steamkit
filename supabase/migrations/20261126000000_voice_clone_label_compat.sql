-- Align the legacy voice_clones.name column with the current app's label field.
-- Keep old names as nullable data while backfilling the app-facing label.

begin;

alter table public.voice_clones
  add column if not exists label text;

do $migration$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'voice_clones'
      and column_name = 'name'
  ) then
    update public.voice_clones
    set label = coalesce(nullif(btrim(label), ''), nullif(btrim(name), ''), 'Voice ' || id::text)
    where label is null or btrim(label) = '';

    alter table public.voice_clones
      alter column name drop not null;
  else
    update public.voice_clones
    set label = coalesce(nullif(btrim(label), ''), 'Voice ' || id::text)
    where label is null or btrim(label) = '';
  end if;
end
$migration$;

alter table public.voice_clones
  alter column label set not null;

select pg_notify('pgrst', 'reload schema');
commit;
