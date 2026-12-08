// Shared shapes between the /api/admin/* route handlers and the admin
// ad-account-assignment page's client components - keeps the two from
// drifting independently (same convention as lib/settingsTypes.ts).

export interface AdminAdAccountRow {
  /** Always the "act_..." normalized form - see mcp-server/meta-client.ts's normalizeAdAccountId. */
  adAccountId: string;
  name: string | null;
  accountStatus: number;
  currency: string | null;
  assignedToEmail: string | null;
  assignedAt: string | null;
  /** The Facebook Page saved on this assignment's row, if any - see AdAccountAssignment.pageId. */
  pageId: string | null;
  pageName: string | null;
}

/** One Facebook Page the Meta System User token manages (GET /me/accounts) - see mcp-server/meta-client.ts's listPages. */
export interface AdminPageOption {
  id: string;
  name: string;
}

export interface AdminAdAccountsResponse {
  accounts: AdminAdAccountRow[];
  /** Every Page the System User token can see, for the admin to pick from when assigning. */
  pages: AdminPageOption[];
  /** Set instead of failing the whole response if just the Pages call fails (e.g. missing pages_show_list permission). */
  pagesError: string | null;
}

export interface AdminUserSearchResult {
  id: string;
  email: string;
}
