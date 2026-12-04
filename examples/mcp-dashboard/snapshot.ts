export const SNAPSHOT_URI = "dashboard://me/snapshot";

export type DashboardRow = { title: string; detail: string; url?: string };
export type Snapshot = {
  updatedAt: string;
  revision: number;
  calendar: DashboardRow[];
  unread: DashboardRow[];
  reviews: DashboardRow[];
};

function calendar(revision: number): DashboardRow[] {
  return [
    { title: "Team sync", detail: "09:30" },
    {
      title: revision % 2 ? "Design review" : "Planning workshop",
      detail: "11:00",
    },
    { title: "Focus time", detail: "14:00" },
  ];
}

function unread(revision: number): DashboardRow[] {
  const senders = ["Avery", "Morgan", "Casey", "Jordan", "Riley"];
  return Array.from({ length: 10 }, (_, index) => ({
    title: `Project update ${revision * 10 - index}`,
    detail: `${senders[index % senders.length]} · ${index * 3 + 1} min ago`,
  }));
}

function reviews(revision: number): DashboardRow[] {
  return [
    {
      title: "Improve onboarding copy",
      detail: `example/web #${200 + revision}`,
    },
    {
      title: "Add a dashboard smoke test",
      detail: `example/tools #${40 + revision}`,
    },
  ];
}

export function mockSnapshot(revision: number): Snapshot {
  return {
    updatedAt: new Date().toISOString(),
    revision,
    calendar: calendar(revision),
    unread: unread(revision),
    reviews: reviews(revision),
  };
}

export type Section = {
  id: string;
  title: string;
  rows: DashboardRow[];
  updatedAt?: string;
  notice?: string;
  link?: string;
};
export type LiveSnapshot = {
  mode: "live";
  updatedAt: string;
  sections: Section[];
};
