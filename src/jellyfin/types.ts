export interface PublicSystemInfo {
  ServerName?: string;
  Version?: string;
  Id?: string;
}

export interface AuthResult {
  AccessToken: string;
  User: { Id: string; Name?: string };
  ServerId?: string;
}

export interface QuickConnectResult {
  Authenticated: boolean;
  Secret: string;
  Code: string;
}

export interface UserItemData {
  PlaybackPositionTicks?: number;
  PlayedPercentage?: number;
  Played?: boolean;
}

export interface MediaStream {
  Index: number;
  Type: "Video" | "Audio" | "Subtitle" | string;
  Codec?: string;
  Language?: string;
  DisplayTitle?: string;
  IsDefault?: boolean;
  IsForced?: boolean;
  IsTextSubtitleStream?: boolean;
  IsExternal?: boolean;
  DeliveryMethod?: string;
  DeliveryUrl?: string;
}

export interface MediaSource {
  Id: string;
  Name?: string;
  Container?: string;
  RunTimeTicks?: number;
  SupportsDirectPlay?: boolean;
  SupportsDirectStream?: boolean;
  SupportsTranscoding?: boolean;
  TranscodingUrl?: string;
  TranscodingContainer?: string;
  MediaStreams?: MediaStream[];
  DefaultAudioStreamIndex?: number;
  DefaultSubtitleStreamIndex?: number;
}

export interface BaseItem {
  Id: string;
  Name: string;
  Type?: string;
  CollectionType?: string;
  Overview?: string;
  ProductionYear?: number;
  RunTimeTicks?: number;
  IndexNumber?: number;
  ParentIndexNumber?: number;
  SeriesName?: string;
  SeriesId?: string;
  SeasonId?: string;
  ImageTags?: Record<string, string>;
  BackdropImageTags?: string[];
  UserData?: UserItemData;
  MediaSources?: MediaSource[];
  ChildCount?: number;
}

export interface QueryResult<T> {
  Items: T[];
  TotalRecordCount?: number;
}

export interface PlaybackInfoResponse {
  MediaSources: MediaSource[];
  PlaySessionId: string;
  ErrorCode?: string;
}

export interface MediaSegment {
  Id?: string;
  ItemId?: string;
  Type?: string;
  StartTicks?: number;
  EndTicks?: number;
}
