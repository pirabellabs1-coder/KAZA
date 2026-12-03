"use client";

import { useState } from "react";
import Link from "next/link";
import { logout } from "@/actions/auth";
import { Search, Menu } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { AdminSidebar } from "@/components/admin/sidebar";
import { NotificationBell } from "@/components/shared/notification-bell";
import { getInitials } from "@/lib/utils";
import { KaaboMark } from "@/components/brand/kaabo-logo";

interface AdminHeaderProps {
  user: {
    firstName: string;
    lastName: string;
    email: string;
  };
  notificationCount?: number;
}

export function AdminHeader({
  user,
  notificationCount = 0,
}: AdminHeaderProps) {
  const [searchQuery, setSearchQuery] = useState("");
  const [mobileOpen, setMobileOpen] = useState(false);

  async function handleLogout() {
    try {
      await logout();
    } catch {
      // ignore — redirection forcée ci-dessous
    }
    window.location.href = "/";
  }

  return (
    <header className="sticky top-0 z-40 flex h-16 shrink-0 items-center gap-3 border-b border-border bg-white px-4 lg:px-6">
      {/* Mobile burger (lg:hidden) */}
      <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
        <SheetTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            className="lg:hidden"
            aria-label="Ouvrir le menu"
          >
            <Menu className="size-5" />
          </Button>
        </SheetTrigger>
        <SheetContent
          side="left"
          className="w-[260px] p-0"
          showCloseButton={false}
        >
          <SheetTitle className="sr-only">Menu d&apos;administration</SheetTitle>
          <AdminSidebar user={user} onNavigate={() => setMobileOpen(false)} />
        </SheetContent>
      </Sheet>

      {/* Mobile logo */}
      <Link href="/admin" className="flex items-center gap-2 lg:hidden">
        <KaaboMark variant="navy" className="size-7" />
        <span className="font-heading text-sm font-bold text-kaza-navy">
          Admin
        </span>
      </Link>

      {/* Global search */}
      <div className="relative ml-2 hidden flex-1 md:block md:max-w-md">
        <Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          type="search"
          placeholder="Rechercher utilisateurs, annonces, litiges..."
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          className="pl-9"
        />
      </div>

      <div className="flex-1 md:hidden" />

      {/* Right side actions */}
      <div className="flex items-center gap-1">
        {/* Mobile search */}
        <Button
          variant="ghost"
          size="icon"
          className="md:hidden"
          aria-label="Rechercher"
        >
          <Search className="size-5" />
        </Button>

        {/* Notifications — cloche cliquable avec dropdown réel */}
        <NotificationBell initialUnread={notificationCount} />

        {/* Admin avatar */}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              className="ml-1 rounded-full"
              aria-label="Compte administrateur"
            >
              <Avatar className="size-8">
                <AvatarFallback className="bg-kaza-navy text-xs text-white">
                  {getInitials(user.firstName, user.lastName)}
                </AvatarFallback>
              </Avatar>
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-56">
            <DropdownMenuLabel className="font-normal">
              <div className="flex flex-col gap-1">
                <p className="text-sm font-medium">
                  {user.firstName} {user.lastName}
                </p>
                <p className="text-xs text-muted-foreground">{user.email}</p>
                <Badge variant="secondary" className="mt-1 w-fit text-xs">
                  Administrateur
                </Badge>
              </div>
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            <DropdownMenuItem asChild>
              <Link href="/admin/settings">Paramètres plateforme</Link>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              variant="destructive"
              onSelect={(e) => {
                e.preventDefault();
                void handleLogout();
              }}
            >
              Se déconnecter
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </header>
  );
}
