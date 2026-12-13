export interface AppItem {
  id: string;
  name: string;
  label: string;
  description: string;
  logo_url: string | null;
  app_url: string | null;
  app_url_2: string | null;
  app_url_3: string | null;
  app_url_4: string | null;
  tone: string;
  ring_color?: string | null;
  open_in_new_tab?: boolean;
  sort_order: number;
  vip_text: string;
  open_text: string;
  is_active: boolean;
  created_at: string;
}

export interface StreamPlatformItem {
  id: string;
  name: string;
  category: string;
  description: string;
  icon_url: string | null;
  platform_url: string | null;
  sort_order: number;
  is_active: boolean;
  created_at: string;
}

export interface SliderPhoto {
  id: string;
  image_data: string;
  sort_order: number;
  created_at: string;
}

export type MessageReactionKey = '👍' | '❤️' | '🔥' | '👏' | '🤩';

export const MESSAGE_REACTION_KEYS: MessageReactionKey[] = ['👍', '❤️', '🔥', '👏', '🤩'];

export interface MessagePollOption {
  id: string;
  label: string;
  votes: number;
}

export interface MessagePoll {
  question: string;
  options: MessagePollOption[];
  totalVotes: number;
}

export interface AdminMessage {
  id: string;
  title: string;
  body: string;
  image_data?: string | null;
  poll_question?: string | null;
  poll_options?: string[];
  poll?: MessagePoll | null;
  likes: number;
  reactions?: Partial<Record<MessageReactionKey, number>>;
  is_permanent?: boolean;
  created_at: string;
  updated_at: string;
}

export interface MessageEngagementStat {
  likes: number;
  reactions: Partial<Record<MessageReactionKey, number>>;
  pollVotes: Record<string, number>;
  pollTotal: number;
}

export interface SiteStats {
  totalUniqueUsers: number;
  todayUniqueUsers: number;
  activeNow: number;
  totalVisits: number;
}

export interface TelegramStats {
  subscribers: number | null;
  formatted: string | null;
  isLive: boolean;
  username: string | null;
}

export type SocialPlatform = 'telegram' | 'youtube' | 'whatsapp' | 'instagram' | 'apk';

export type SocialLinksMap = Partial<Record<SocialPlatform, string>>;
