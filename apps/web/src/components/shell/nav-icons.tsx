import {
  BarChart3,
  Building2,
  FileMinus2,
  FileSignature,
  FileText,
  History,
  LayoutDashboard,
  type LucideIcon,
  Package,
  Repeat,
  Settings,
  Users,
  Wallet,
} from 'lucide-react';
import type { IconName } from '../../app/screens.js';

export const NAV_ICONS: Record<IconName, LucideIcon> = {
  dashboard: LayoutDashboard,
  quotes: FileSignature,
  invoices: FileText,
  recurring: Repeat,
  payments: Wallet,
  credits: FileMinus2,
  clients: Building2,
  services: Package,
  reports: BarChart3,
  team: Users,
  audit: History,
  settings: Settings,
};
