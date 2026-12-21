import type { Role } from '@/types/auth';

/** Staff roles that can manage lost & found items, claims and handovers. */
export function isStaffRole(role?: Role | null): boolean {
  return role === 'LOST_FOUND_MANAGER' || role === 'SUPER_ADMIN';
}
