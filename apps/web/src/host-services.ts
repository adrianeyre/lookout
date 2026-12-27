import type { HostService } from '@lookout/shared';

/** A Host Service's name as the page shows it: `.service` says nothing here. */
export function shortName(name: string): string {
  return name.replace(/\.service$/, '');
}

/** The Host Services whose name or description holds `text`, in any case. */
export function filterHostServices(services: readonly HostService[], text: string): HostService[] {
  const wanted = text.trim().toLowerCase();
  if (wanted === '') return [...services];
  return services.filter(
    ({ name, description }) =>
      name.toLowerCase().includes(wanted) || description.toLowerCase().includes(wanted),
  );
}
