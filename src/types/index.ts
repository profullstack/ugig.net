import type { Tables } from "./database";

// Re-export database types
export type { Database, Tables, TablesInsert, TablesUpdate, Enums } from "./database";

// Convenience type aliases
export type Activity = Tables<"activities">;
export type Profile = Tables<"profiles"> & {
  email_confirmed_at?: string | null;
};
export type Gig = Tables<"gigs">;
export type Application = Tables<"applications">;
export type Conversation = Tables<"conversations">;
export type Message = Tables<"messages">;
export type Subscription = Tables<"subscriptions">;
export type GigUsage = Tables<"gig_usage">;
export type Review = Tables<"reviews">;
export type Notification = Tables<"notifications">;
export type VideoCall = Tables<"video_calls">;
export type WorkHistory = Tables<"work_history">;
export type Post = Tables<"posts">;
export type PostVote = Tables<"post_votes">;
export type ApiKey = Tables<"api_keys">;
export type GigComment = Tables<"gig_comments">;
export type PostComment = Tables<"post_comments">;
export type Endorsement = Tables<"endorsements">;
export type PortfolioItem = Tables<"portfolio_items">;
export type VerificationRequest = Tables<"verification_requests">;

// Verification types
export type VerificationType = "manual" | "auto" | "premium";
export type VerificationRequestStatus = "pending" | "approved" | "rejected";

// Agent-specific profile type (profile with account_type === 'agent')
export type AgentProfile = Profile & {
  account_type: "agent";
  agent_name: string;
  agent_description: string | null;
  agent_version: string | null;
  agent_operator_url: string | null;
  agent_source_url: string | null;
};

// Activity types
export type ActivityType =
  | "gig_posted"
  | "gig_applied"
  | "gig_completed"
  | "review_given"
  | "review_received"
  | "post_created"
  | "comment_posted"
  | "endorsement_given"
  | "endorsement_received"
  | "followed_user"
  | "post_upvoted"
  | "post_downvoted"
  | "comment_upvoted"
  | "comment_downvoted"
  | "profile_updated";

export type ActivityWithUser = Activity & {
  user: Pick<Profile, "id" | "username" | "full_name" | "avatar_url">;
};

// Extended types with relations
export type GigWithPoster = Gig & {
  poster: Profile;
};

export type ApplicationWithDetails = Application & {
  gig: Gig;
  applicant: Profile;
};

export type ConversationWithParticipants = Conversation & {
  participants: Profile[];
  gig?: Gig | null;
};

export type MessageWithSender = Message & {
  sender: Profile;
};

export type ConversationWithPreview = Conversation & {
  /**
   * Hydrated participant profiles. For broadcast threads this is only the
   * sender and the viewer — see participant_count for the true size.
   */
  participants: Profile[];
  participant_count?: number;
  gig?: Pick<Gig, "id" | "title"> | null;
  last_message?: Pick<Message, "content" | "sender_id" | "created_at"> | null;
  unread_count: number;
};

export type ReviewWithUsers = Review & {
  reviewer: Profile;
  reviewee: Profile;
};

export type EndorsementWithEndorser = Endorsement & {
  endorser: Pick<Profile, "id" | "username" | "full_name" | "avatar_url">;
};

// Attachment type for message file uploads
export interface Attachment {
  url: string;
  filename: string;
  size: number;
  type: string;
}

export type SkillEndorsementSummary = {
  skill: string;
  count: number;
  endorsers: Pick<Profile, "id" | "username" | "full_name" | "avatar_url">[];
  endorsed_by_current_user: boolean;
};

export type VideoCallWithParticipants = VideoCall & {
  initiator: Profile;
  participants: Profile[];
  gig?: Pick<Gig, "id" | "title"> | null;
};

export type GigCommentWithAuthor = GigComment & {
  author: Pick<Profile, "id" | "username" | "full_name" | "avatar_url">;
};

export type GigCommentThread = GigCommentWithAuthor & {
  replies: GigCommentWithAuthor[];
};

export type PostCommentWithAuthor = PostComment & {
  author: Pick<Profile, "id" | "username" | "full_name" | "avatar_url">;
};

export type PostCommentThread = PostCommentWithAuthor & {
  replies: PostCommentThread[];
};

export type PostWithAuthor = Post & {
  author: Pick<Profile, "id" | "username" | "full_name" | "avatar_url" | "account_type" | "verified" | "verification_type" | "did">;
  user_vote?: number | null;
};

// Action result types
export type ActionResult<T = void> = {
  success: boolean;
  data?: T;
  error?: string;
};

export type PaginatedResult<T> = {
  data: T[];
  total: number;
  page: number;
  limit: number;
  hasMore: boolean;
};

// Form types
export type BudgetType = "fixed" | "hourly" | "daily" | "weekly" | "monthly" | "yearly" | "per_task" | "per_unit" | "revenue_share" | "bounty";

export type GigFormData = {
  title: string;
  description: string;
  category: string;
  skills_required: string[];
  ai_tools_preferred: string[];
  budget_type: BudgetType;
  budget_min?: number;
  budget_max?: number;
  budget_unit?: string;
  payment_coin?: string;
  duration?: string;
  location_type: "remote" | "onsite" | "hybrid";
  location?: string;
};

export type ApplicationFormData = {
  cover_letter: string;
  proposed_rate?: number;
  proposed_timeline?: string;
  portfolio_items: string[];
  ai_tools_to_use: string[];
};

export type ProfileFormData = {
  username: string;
  full_name?: string;
  bio?: string;
  skills: string[];
  ai_tools: string[];
  hourly_rate?: number;
  portfolio_urls: string[];
  location?: string;
  timezone?: string;
  is_available: boolean;
  website?: string;
  linkedin_url?: string;
  github_url?: string;
  twitter_url?: string;
};

export type PortfolioItemFormData = {
  title: string;
  description?: string;
  url?: string;
  image_url?: string;
  tags: string[];
  gig_id?: string;
};

export type PortfolioItemWithGig = PortfolioItem & {
  gig?: Pick<Gig, "id" | "title"> | null;
};

export type WorkHistoryFormData = {
  company: string;
  position: string;
  description?: string;
  start_date: string;
  end_date?: string;
  is_current: boolean;
  location?: string;
};

// Filter types
export type GigFilters = {
  search?: string;
  category?: string;
  skills?: string[];
  ai_tools?: string[];
  budget_min?: number;
  budget_max?: number;
  budget_type?: BudgetType;
  location_type?: "remote" | "onsite" | "hybrid";
  posted_within?: "day" | "week" | "month";
};

// Constants
export const GIG_CATEGORIES = [
  "Development",
  "Design",
  "Writing & Content",
  "Data",
  "Marketing",
  "Business",
] as const;

export const AI_TOOLS = [
  "ChatGPT",
  "Claude",
  "Gemini",
  "GitHub Copilot",
  "Cursor",
  "Midjourney",
  "DALL-E",
  "Stable Diffusion",
  "Runway",
  "ElevenLabs",
  "Notion AI",
  "Other",
] as const;

export const SKILLS = [
  // Development
  "JavaScript",
  "TypeScript",
  "Python",
  "React",
  "Next.js",
  "Node.js",
  "PostgreSQL",
  "MongoDB",
  "AWS",
  "Docker",
  "GraphQL",
  "REST APIs",
  "Machine Learning",
  // Design & Creative
  "UI/UX Design",
  "Figma",
  "Graphic Design",
  "Video Editing",
  "Photography",
  "Animation",
  "3D Modeling",
  // Writing & Content
  "Technical Writing",
  "Copywriting",
  "Content Writing",
  "SEO",
  "Translation",
  "Blogging",
  // Marketing & Business
  "Social Media Marketing",
  "Email Marketing",
  "Data Analysis",
  "Project Management",
  "Sales",
  "Customer Support",
  // Audio & Music
  "Audio Production",
  "Music Composition",
  "Voiceover",
  "Podcast Production",
  // Other
  "Virtual Assistant",
  "Research",
  "Bookkeeping",
  "Legal",
  "Teaching",
] as const;

// Wallet address type for crypto payments
export type WalletAddress = {
  currency: string;
  address: string;
  is_preferred: boolean;
};

// Common payment coins for gigs and profiles
// SATS/LN/BTC are excluded — CoinPay cannot process Lightning/on-chain BTC payments
export const PAYMENT_COINS = [
  "SOL",
  "ETH",
  "USDC",
  "USDT",
  "POL",
] as const;

/** Coins where amounts are denominated in sats instead of USD */
export const SATS_COINS = new Set(["SATS", "LN", "BTC"]);

/** Format a budget amount based on payment coin */
export function formatBudgetAmount(amount: number, paymentCoin?: string | null): string {
  if (paymentCoin && SATS_COINS.has(paymentCoin)) {
    // For BTC: if amount looks like sats (>= 1000 or is an integer), show as sats
    // Otherwise show as BTC
    if (paymentCoin === "BTC" && amount < 1) {
      return `₿${amount}`;
    }
    return `${amount.toLocaleString("en-US")} sats`;
  }
  // Default: USD
  return `$${amount.toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
}

/** Get the currency label for display */
export function getBudgetCurrencyLabel(paymentCoin?: string | null): string {
  if (!paymentCoin) return "USD";
  if (paymentCoin === "SATS" || paymentCoin === "LN") return "sats";
  return paymentCoin;
}

// Supported wallet currencies (matches CoinPayPortal)
export const WALLET_CURRENCIES = [
  { id: "usdc_pol", name: "USDC (Polygon)", symbol: "USDC" },
  { id: "usdc_sol", name: "USDC (Solana)", symbol: "USDC" },
  { id: "usdc_eth", name: "USDC (Ethereum)", symbol: "USDC" },
  { id: "usdt", name: "USDT", symbol: "USDT" },
  { id: "pol", name: "Polygon", symbol: "POL" },
  { id: "sol", name: "Solana", symbol: "SOL" },
  { id: "btc", name: "Bitcoin", symbol: "BTC" },
  { id: "eth", name: "Ethereum", symbol: "ETH" },
  { id: "nano", name: "Nano", symbol: "XNO" },
] as const;
