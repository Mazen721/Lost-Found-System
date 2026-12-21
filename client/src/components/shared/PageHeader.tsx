import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

interface PageHeaderProps {
  title: ReactNode;
  description?: ReactNode;
  eyebrow?: ReactNode;
  actions?: ReactNode;
  className?: string;
}

export function PageHeader({
  title,
  description,
  eyebrow,
  actions,
  className,
}: PageHeaderProps) {
  return (
    <header
      className={cn(
        'flex min-w-0 flex-col gap-4 border-b border-border/80 pb-6 sm:flex-row sm:items-end sm:justify-between',
        className,
      )}
    >
      <div className="flex min-w-0 flex-col space-y-2">
        {eyebrow ? (
          <div className="min-w-0 break-words text-[11px] font-semibold uppercase tracking-[0.2em] text-primary [overflow-wrap:anywhere]">
            {eyebrow}
          </div>
        ) : null}
        <h1 className="min-w-0 break-words font-display text-3xl leading-tight text-foreground [overflow-wrap:anywhere] sm:text-4xl">
          {title}
        </h1>
        {description ? (
          <p className="max-w-2xl break-words text-sm leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">
            {description}
          </p>
        ) : null}
      </div>
      {actions ? (
        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">{actions}</div>
      ) : null}
    </header>
  );
}
