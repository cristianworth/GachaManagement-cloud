begin;

revoke execute on function public.reset_application_data() from public, anon, authenticated;
revoke delete on public.event_candidates, public.weekly_batch_items, public.weekly_batches,
    public.profile_task_batch_items from public, anon, authenticated;

drop policy if exists "public profile task batch items" on public.profile_task_batch_items;
create policy "public profile task batch items" on public.profile_task_batch_items
    for all to anon using (true) with check (true);

drop policy if exists "public profile task batch decisions" on public.profile_task_batch_decisions;
create policy "public profile task batch decisions" on public.profile_task_batch_decisions
    for all to anon using (true) with check (true);

notify pgrst, 'reload schema';
commit;
