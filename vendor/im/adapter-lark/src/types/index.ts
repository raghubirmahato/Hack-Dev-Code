/** Retained Feishu OpenAPI declarations from satori@662c3daff128b4b610ebbc393bac388679e60010. */
export * from './auth.ts'
export * from './im.ts'
export * from './contact.ts'


export interface AppFeedNotify {
  /** \u662f\u5426\u5173\u95ed\u901a\u77e5 */
  close_notify?: boolean
  /** \u81ea\u5b9a\u4e49\u8bed\u97f3\u64ad\u62a5\u6587\u672c\u5185\u5bb9 */
  custom_sound_text?: string
  /** \u662f\u5426\u64ad\u62a5\u81ea\u5b9a\u4e49\u8bed\u97f3 */
  with_custom_sound?: boolean
}

export interface AvatarInfo {
  /** 72*72\u50cf\u7d20\u5934\u50cf\u94fe\u63a5 */
  avatar_72?: string
  /** 240*240\u50cf\u7d20\u5934\u50cf\u94fe\u63a5 */
  avatar_240?: string
  /** 640*640\u50cf\u7d20\u5934\u50cf\u94fe\u63a5 */
  avatar_640?: string
  /** \u539f\u59cb\u5934\u50cf\u94fe\u63a5 */
  avatar_origin?: string
}

export interface BatchMessageReadUser {
  /** \u5df2\u8bfb\u4eba\u6570 */
  read_count: string
  /** \u603b\u4eba\u6570 */
  total_count: string
}

export interface BatchMessageRecallProgress {
  /** \u8be5\u6761\u6279\u91cf\u6d88\u606f\u662f\u5426\u88ab\u6267\u884c\u8fc7\u64a4\u56de\u64cd\u4f5c */
  recall?: boolean
  /** \u5df2\u7ecf\u6210\u529f\u64a4\u56de\u7684\u6d88\u606f\u6570\u91cf */
  recall_count?: number
}

export interface BatchMessageSendProgress {
  /** \u6279\u91cf\u8bf7\u6c42\u4e2d\u6709\u6548\u7684userid\u6570\u91cf(\u5305\u542b\u673a\u5668\u4eba\u4e0d\u53ef\u89c1\u7528\u6237) */
  valid_user_ids_count?: number
  /** \u5df2\u7ecf\u6210\u529f\u7ed9\u7528\u6237\u53d1\u9001\u6210\u529f\u7684\u6d88\u606f\u6570\u91cf */
  success_user_ids_count?: number
  /** \u5df2\u8bfb\u4fe1\u606f\u7528\u6237\u6570\u91cf */
  read_user_ids_count?: number
}

export interface ChatMenuItem {
  /** \u83dc\u5355\u7c7b\u578b */
  action_type: 'NONE' | 'REDIRECT_LINK'
  /** \u8df3\u8f6c\u94fe\u63a5 */
  redirect_link?: ChatMenuItemRedirectLink
  /** image_key */
  image_key?: string
  /** \u540d\u79f0 */
  name: string
  /**
   * \u56fd\u9645\u5316\u540d\u79f0\uff0c\u4e00\u7ea7\u83dc\u5355\u540d\u79f0\u5b57\u7b26\u6570\u8981\u57281\u52308\u8303\u56f4\u5185\uff0c\u4e8c\u7ea7\u83dc\u5355\u540d\u79f0\u5b57\u7b26\u6570\u8981\u57281\u523024\u8303\u56f4\u5185\u3002
   * **\u6ce8\u610f\uff1a**
   * 1\u4e2d\u6587=2\u82f1\u6587=2\u5176\u4ed6\u8bed\u8a00\u5b57\u7b26=2\u5b57\u7b26
   */
  i18n_names?: I18nNames
}

export interface ChatMenuItemRedirectLink {
  common_url?: string
  ios_url?: string
  android_url?: string
  pc_url?: string
  web_url?: string
}

export interface ChatMenuSecondLevel {
  /** \u4e8c\u7ea7\u83dc\u5355\u4fe1\u606f */
  chat_menu_item?: ChatMenuItem
}

export interface ChatMenuTopLevel {
  /** \u4e00\u7ea7\u83dc\u5355\u4fe1\u606f */
  chat_menu_item: ChatMenuItem
  /** \u4e8c\u7ea7\u83dc\u5355\u5217\u8868 */
  children?: ChatMenuSecondLevel[]
}

export interface ChatMenuTree {
  /** \u4e00\u7ea7\u83dc\u5355\u5217\u8868 */
  chat_menu_top_levels: ChatMenuTopLevel[]
}

export interface ChatTab {
  /** Tab\u540d\u79f0 */
  tab_name?: string
  /** Tab\u7c7b\u578b */
  tab_type: 'message' | 'doc_list' | 'doc' | 'pin' | 'meeting_minute' | 'chat_announcement' | 'url' | 'file' | 'files_resources' | 'images_videos' | 'task'
  /** Tab\u5185\u5bb9 */
  tab_content?: ChatTabContent
  /** Tab\u7684\u914d\u7f6e */
  tab_config?: ChatTabConfig
}

export interface ChatTabConfig {
  /** \u7fa4Tab\u56fe\u6807 */
  icon_key?: string
  /** \u7fa4tab\u662f\u5426App\u5185\u5d4c\u6253\u5f00 */
  is_built_in?: boolean
}

export interface ChatTabContent {
  /** URL\u7c7b\u578b */
  url?: string
  /** Doc\u94fe\u63a5 */
  doc?: string
  /** \u4f1a\u8bae\u7eaa\u8981 */
  meeting_minute?: string
  /** \u4efb\u52a1 */
  task?: string
}

export interface ChatTopNotice {
  /** \u7f6e\u9876\u7684\u7c7b\u578b */
  action_type?: '1' | '2'
  /** \u6d88\u606fID */
  message_id?: string
}

export interface Contact {
  contact_type?: 1 | 2 | 3
  /** \u8054\u7cfb\u4eba\u540d */
  contact_name?: string
}

export interface CreateTag {
  /** \u6807\u7b7e\u7c7b\u578b */
  tag_type: 'tenant'
  /** \u6807\u7b7e\u9ed8\u8ba4\u540d\u79f0 */
  name: string
  /** i18n\u6807\u7b7e\u540d\u79f0\u96c6\u5408 */
  i18n_names?: TagI18nName[]
}

export interface CreateTagFailReason {
  /** \u540d\u79f0\u91cd\u590d\u7684\u6807\u7b7eid */
  duplicate_id?: string
}

export interface CustomAttr {
  /** \u81ea\u5b9a\u4e49\u5b57\u6bb5id */
  id: string
  /** \u81ea\u5b9a\u4e49\u5b57\u6bb5\u7c7b\u578b */
  type: string
  /** \u9009\u9879\u5b9a\u4e49\uff0c\u5f53type\u4e3aENUMERATION\u6216\u8005PICTURE_ENUM\u65f6\u6b64\u9879\u6709\u503c\uff0c\u5217\u4e3e\u6240\u6709\u53ef\u9009\u9879 */
  options?: CustomAttrOptions
  /** \u591a\u8bed\u8a00\u540d\u79f0 */
  i18n_name?: I18nContent[]
}

export interface CustomAttrGenericUser {
  /** \u7528\u6237id */
  id: string
  /** \u7528\u6237\u7c7b\u578b 1 User 2 Bot 11 Mail */
  type: number
}

export interface CustomAttrOption {
  /** \u679a\u4e3e\u7c7b\u578b\u9009\u9879id */
  id: string
  /** \u679a\u4e3e\u9009\u9879\u503c */
  value: string
  /** \u540d\u79f0 */
  name?: string
}

export interface CustomAttrOptions {
  /** \u9ed8\u8ba4\u9009\u9879id */
  default_option_id?: string
  /** \u9009\u9879\u7c7b\u578b */
  option_type: 'TEXT' | 'PICTURE'
  /** \u9009\u9879\u5217\u8868 */
  options: CustomAttrOption[]
}

export interface Department {
  /** \u90e8\u95e8\u540d\u79f0 */
  name: string
  /** \u56fd\u9645\u5316\u7684\u90e8\u95e8\u540d\u79f0 */
  i18n_name?: DepartmentI18nName
  /** \u7236\u90e8\u95e8\u7684\u90e8\u95e8ID */
  parent_department_id: string
  /** \u672c\u90e8\u95e8\u7684\u81ea\u5b9a\u4e49\u90e8\u95e8ID */
  department_id?: string
  /** \u90e8\u95e8\u7684open_id */
  open_department_id?: string
  /** \u90e8\u95e8\u4e3b\u7ba1\u7528\u6237ID */
  leader_user_id?: string
  /** \u90e8\u95e8\u7fa4ID */
  chat_id?: string
  /** \u90e8\u95e8\u7684\u6392\u5e8f */
  order?: string
  /** \u90e8\u95e8\u5355\u4f4d\u81ea\u5b9a\u4e49ID\u5217\u8868\uff0c\u5f53\u524d\u53ea\u652f\u6301\u4e00\u4e2a */
  unit_ids?: string[]
  /** \u90e8\u95e8\u4e0b\u7528\u6237\u7684\u4e2a\u6570 */
  member_count?: number
  /** \u90e8\u95e8\u72b6\u6001 */
  status?: DepartmentStatus
  /** \u90e8\u95e8\u8d1f\u8d23\u4eba */
  leaders?: DepartmentLeader[]
  /** \u90e8\u95e8\u7fa4\u96c7\u5458\u7c7b\u578b\u9650\u5236 */
  group_chat_employee_types?: number[]
  /** \u90e8\u95e8HRBP */
  department_hrbps?: string[]
  /** \u90e8\u95e8\u4e0b\u4e3b\u5c5e\u7528\u6237\u7684\u4e2a\u6570 */
  primary_member_count?: number
}

export interface DepartmentI18nName {
  /** \u90e8\u95e8\u7684\u4e2d\u6587\u540d */
  zh_cn?: string
  /** \u90e8\u95e8\u7684\u65e5\u6587\u540d */
  ja_jp?: string
  /** \u90e8\u95e8\u7684\u82f1\u6587\u540d */
  en_us?: string
}

export interface DepartmentLeader {
  /** \u8d1f\u8d23\u4eba\u7c7b\u578b */
  leaderType: 1 | 2
  /** \u8d1f\u8d23\u4ebaID */
  leaderID: string
}

export interface DepartmentStatus {
  /** \u662f\u5426\u88ab\u5220\u9664 */
  is_deleted?: boolean
}

export type EeKunlunCommonI18nI18nText = Record<EeKunlunCommonI18nLanguageCode, string>

export type EeKunlunCommonI18nLanguageCode = string

export interface Emoji {
  /** emoji\u7c7b\u578b */
  emoji_type: string
}

export interface EmployeeTypeEnum {
  /** \u679a\u4e3e\u503cid */
  enum_id?: string
  /** \u679a\u4e3e\u503c */
  enum_value?: string
  /** \u679a\u4e3e\u5185\u5bb9 */
  content: string
  /** \u7c7b\u578b */
  enum_type: 1 | 2
  /** \u7c7b\u578b */
  enum_status: 1 | 2
  /** i18n\u5b9a\u4e49 */
  i18n_content?: I18nContent[]
}

export interface FailedReason {
  /** \u9519\u8bef\u7801 */
  error_code?: number
  /** \u9519\u8bef\u4fe1\u606f */
  error_message?: string
  /** \u7528\u6237id */
  user_id?: string
}

export interface File {
  /** \u9644\u4ef6 Token */
  token?: string
  /** \u6587\u4ef6\u540d */
  name?: string
  /** \u89c6\u56fe\u7c7b\u578b\uff0c\u5361\u7247\u89c6\u56fe\uff08\u9ed8\u8ba4\uff09\u6216\u9884\u89c8\u89c6\u56fe */
  view_type?: 1 | 2
}

export interface FollowUp {
  /** \u5185\u5bb9 */
  content: string
  /** \u591a\u8bed\u8a00\u5185\u5bb9 */
  i18n_contents?: I18nContent[]
}

export interface FunctionalRoleMember {
  /** \u6210\u5458ID */
  user_id?: string
  /** \u7ba1\u7406\u8303\u56f4\u7684\u7c7b\u578b */
  scope_type?: 'All' | 'Part' | 'None'
  /** \u8868\u793a\u8be5\u89d2\u8272\u6210\u5458\u7684\u7ba1\u7406\u8303\u56f4\uff0cscope_type\u4e3a“\u6307\u5b9a\u8303\u56f4”\u65f6\uff0c\u8fd4\u56de\u8be5\u503c */
  department_ids?: string[]
}

export interface FunctionalRoleMemberResult {
  /** \u7528\u6237ID */
  user_id: string
  /** \u6210\u5458\u5904\u7406\u7ed3\u679c */
  reason: 1 | 2 | 3 | 4 | 5 | 6
}

export interface Group {
  /** \u7528\u6237\u7ec4ID */
  id: string
  /** \u7528\u6237\u7ec4\u540d\u5b57 */
  name: string
  /** \u7528\u6237\u7ec4\u63cf\u8ff0 */
  description?: string
  /** \u7528\u6237\u7ec4\u6210\u5458\u4e2d\u7528\u6237\u7684\u6570\u91cf */
  member_user_count?: number
  /** \u7528\u6237\u7ec4\u6210\u5458\u4e2d\u90e8\u95e8\u7684\u6570\u91cf */
  member_department_count?: number
  /** \u7528\u6237\u7ec4\u7684\u7c7b\u578b */
  type?: 1 | 2
}

export interface I18nContent {
  /** \u8bed\u8a00 */
  locale?: string
  /** i18n\u5185\u5bb9 */
  value?: string
}

export interface I18nNames {
  /** \u4e2d\u6587\u540d */
  zh_cn?: string
  /** \u82f1\u6587\u540d */
  en_us?: string
  /** \u65e5\u6587\u540d */
  ja_jp?: string
}

export interface Image {
  /** \u5bbd\u5ea6\uff0c\u5355\u4f4d px */
  width?: number
  /** \u9ad8\u5ea6\uff0c\u5355\u4f4d px */
  height?: number
  /** \u56fe\u7247 Token */
  token?: string
  /** \u5bf9\u9f50\u65b9\u5f0f */
  align?: 1 | 2 | 3
}

export interface JobFamily {
  /** \u5e8f\u5217\u540d\u79f0\u30021-100\u5b57\u7b26\uff0c\u652f\u6301\u4e2d\u3001\u82f1\u6587\u53ca\u7b26\u53f7 */
  name?: string
  /** \u5e8f\u5217\u63cf\u8ff0\uff0c\u63cf\u8ff0\u5e8f\u5217\u8be6\u60c5\u4fe1\u606f */
  description?: string
  /** \u4e0a\u7ea7\u5e8f\u5217ID\u3002\u9700\u662f\u8be5\u79df\u6237\u7684\u5e8f\u5217ID\u5217\u8868\u4e2d\u7684\u503c\uff0c\u5bf9\u5e94\u552f\u4e00\u7684\u5e8f\u5217\u540d\u79f0\u3002 */
  parent_job_family_id?: string
  /** \u662f\u5426\u542f\u7528 */
  status?: boolean
  /** \u591a\u8bed\u8a00\u5e8f\u5217\u540d\u79f0 */
  i18n_name?: I18nContent[]
  /** \u591a\u8bed\u8a00\u63cf\u8ff0 */
  i18n_description?: I18nContent[]
  /** \u804c\u7ea7\u5e8f\u5217ID */
  job_family_id?: string
}

export interface JobLevel {
  /** \u804c\u7ea7\u540d\u79f0 */
  name?: string
  /** \u804c\u7ea7\u63cf\u8ff0 */
  description?: string
  /** \u804c\u7ea7\u7684\u6392\u5e8f\uff0c\u53ef\u586b\u5165\u81ea\u7136\u6570100-100000\u7684\u6570\u503c\uff0c\u7cfb\u7edf\u6309\u7167\u6570\u503c\u5927\u5c0f\u4ece\u5c0f\u5230\u5927\u6392\u5e8f\u3002\u4e0d\u586b\u5199\u8be5\u5b57\u6bb5\u65f6\uff0c\u9ed8\u8ba4\u65b0\u589e\u6392\u5e8f\u5728\u5f53\u524d\u804c\u7ea7\u5217\u8868\u4e2d\u6700\u540e\u4f4d\uff08\u6700\u5927\u503c\uff09 */
  order?: number
  /** \u662f\u5426\u542f\u7528 */
  status?: boolean
  /** \u804c\u7ea7ID */
  job_level_id?: string
  /** \u591a\u8bed\u8a00\u540d\u79f0 */
  i18n_name?: I18nContent[]
  /** \u591a\u8bed\u8a00\u63cf\u8ff0 */
  i18n_description?: I18nContent[]
}

export interface JobTitle {
  /** \u804c\u52a1ID */
  job_title_id?: string
  /** \u804c\u52a1\u540d\u79f0\u30021-100\u5b57\u7b26\uff0c\u652f\u6301\u4e2d\u3001\u82f1\u6587\u53ca\u7b26\u53f7 */
  name?: string
  /** \u591a\u8bed\u8a00\u804c\u52a1\u540d\u79f0 */
  i18n_name?: I18nContent[]
  /** \u662f\u5426\u542f\u7528 */
  status?: boolean
}

export interface ListChat {
  /** \u7fa4\u7ec4ID */
  chat_id?: string
  /** \u7fa4\u5934\u50cfURL */
  avatar?: string
  /** \u7fa4\u540d\u79f0 */
  name?: string
  /** \u7fa4\u63cf\u8ff0 */
  description?: string
  /** \u7fa4\u4e3bID */
  owner_id?: string
  /** \u7fa4\u4e3bID\u7c7b\u578b */
  owner_id_type?: string
  /** \u662f\u5426\u662f\u5916\u90e8\u7fa4 */
  external?: boolean
  /** tenant key */
  tenant_key?: string
  /** \u7fa4\u72b6\u6001 */
  chat_status?: 'normal' | 'dissolved' | 'dissolved_save'
}

export interface ListMember {
  /** member id\u7c7b\u578b */
  member_id_type?: string
  /** member id */
  member_id?: string
  /** \u540d\u5b57 */
  name?: string
  /** tenant key */
  tenant_key?: string
}

export interface ListModerator {
  /** \u53ef\u53d1\u8a00\u7528\u6237 ID \u7c7b\u578b */
  user_id_type?: string
  /** \u53ef\u53d1\u8a00\u7528\u6237 ID */
  user_id?: string
  /** tenant key */
  tenant_key?: string
}

export interface Member {
  /** \u77e5\u8bc6\u5e93\u534f\u4f5c\u8005 ID \u7c7b\u578b */
  member_type: string
  /** \u77e5\u8bc6\u5e93\u534f\u4f5c\u8005 ID */
  member_id: string
  /** \u77e5\u8bc6\u5e93\u534f\u4f5c\u8005\u89d2\u8272 */
  member_role: string
  /** \u77e5\u8bc6\u5e93\u534f\u4f5c\u8005\u7c7b\u578b */
  type?: 'user' | 'chat' | 'department'
}

export interface Memberlist {
  /** \u6210\u5458ID */
  member_id: string
  /** \u7528\u6237\u7ec4\u6210\u5458\u7684\u7c7b\u578b\uff0c\u76ee\u524d\u53d6\u503c\u4e3a user\u3002\u672a\u6765\u5c06\u652f\u6301department */
  member_type: string
  /** \u6210\u5458ID\u7c7b\u522b\uff0c\u4ec5\u8bf7\u6c42\u53c2\u6570\u4e2d\u6709\u6548 */
  member_id_type?: string
}

export interface MemberResult {
  /** \u6210\u5458ID */
  member_id: string
  /** \u7ed3\u679c\u54cd\u5e94\u7801\uff0c0\u8868\u793a\u6210\u529f */
  code: number
}

export interface Mention {
  /** mention key */
  key: string
  /** \u7528\u6237\u6216\u673a\u5668\u4eba\u7684 id, id \u7c7b\u578b\u4e0e id_type \u4e00\u81f4 */
  id: string
  /** id\u7c7b\u578b\uff0c\u5305\u62ecopen_id\uff0cuser_id\uff0cunion_id \u6216 app_id */
  id_type: string
  /** \u88abat\u7528\u6237\u7684\u59d3\u540d */
  name: string
  /** tenant key */
  tenant_key?: string
}

export interface Message {
  /** \u6d88\u606fid open_message_id */
  message_id?: string
  /** \u6839\u6d88\u606fid open_message_id */
  root_id?: string
  /** \u7236\u6d88\u606f\u7684id open_message_id */
  parent_id?: string
  /** \u6d88\u606f\u6240\u5c5e\u7684\u8bdd\u9898 ID */
  thread_id?: string
  /** \u6d88\u606f\u7c7b\u578b text post card image\u7b49\u7b49 */
  msg_type?: string
  /** \u6d88\u606f\u751f\u6210\u7684\u65f6\u95f4\u6233(\u6beb\u79d2) */
  create_time?: string
  /** \u6d88\u606f\u66f4\u65b0\u7684\u65f6\u95f4\u6233 */
  update_time?: string
  /** \u6d88\u606f\u662f\u5426\u88ab\u64a4\u56de */
  deleted?: boolean
  /** \u6d88\u606f\u662f\u5426\u88ab\u66f4\u65b0 */
  updated?: boolean
  /** \u6240\u5c5e\u7684\u7fa4 */
  chat_id?: string
  /** \u53d1\u9001\u8005\uff0c\u53ef\u4ee5\u662f\u7528\u6237\u6216\u5e94\u7528 */
  sender?: Sender
  /** \u6d88\u606f\u5185\u5bb9,json\u7ed3\u6784 */
  body?: MessageBody
  /** \u88ab\u827e\u7279\u7684\u4eba\u6216\u5e94\u7528\u7684id */
  mentions?: Mention[]
  /** \u5408\u5e76\u6d88\u606f\u7684\u4e0a\u4e00\u5c42\u7ea7\u6d88\u606fid open_message_id */
  upper_message_id?: string
}

export interface MessageBody {
  /** \u6d88\u606fjsonContent */
  content: string
}

export interface MessageReaction {
  /** reaction\u8d44\u6e90ID */
  reaction_id?: string
  /** \u6dfb\u52a0reaction\u7684\u64cd\u4f5c\u4eba */
  operator?: Operator
  /** reaction\u52a8\u4f5c\u7684\u7684unix timestamp(\u5355\u4f4d:ms) */
  action_time?: string
  /** reaction\u8d44\u6e90\u7c7b\u578b */
  reaction_type?: Emoji
}

export interface Object {
  /** \u5bf9\u8c61 ID */
  id?: number
  /** \u5bf9\u8c61 API \u540d\u79f0 */
  api_name?: string
  /** \u5bf9\u8c61\u540d\u79f0 */
  label?: EeKunlunCommonI18nI18nText
  /** \u5bf9\u8c61\u914d\u7f6e */
  settings?: ObjectSettings
}

export interface ObjectSearchLayout {
  /** \u5c55\u793a\u5b57\u6bb5 */
  display_fields?: string[]
}

export interface ObjectSettings {
  /** \u5c55\u793a\u540d\u79f0 */
  display_name?: string
  /** \u5141\u8bb8\u641c\u7d22\u5b57\u6bb5 */
  allow_search_fields?: string[]
  /** \u5c55\u793a\u5b57\u6bb5 */
  search_layout?: ObjectSearchLayout
}

export interface OpenAppFeedCard {
  /** \u4e1a\u52a1 ID */
  biz_id?: string
  /** \u4e3b\u6807\u9898 */
  title?: string
  /** \u5934\u50cf key */
  avatar_key?: string
  /** \u9884\u89c8\u4fe1\u606f */
  preview?: string
  /** \u72b6\u6001\u6807\u7b7e */
  status_label?: OpenFeedStatusLabel
  /** \u4ea4\u4e92\u6309\u94ae */
  buttons?: OpenAppFeedCardButtons
  /** \u8df3\u8f6c\u94fe\u63a5 */
  link?: OpenAppFeedLink
  /** \u5373\u65f6\u63d0\u9192\u72b6\u6001\uff0ctrue-\u6253\u5f00\uff0cfalse-\u5173\u95ed */
  time_sensitive?: boolean
  /** \u901a\u77e5\u8bbe\u7f6e\uff0c\u5f53\u524d\u53ef\u8bbe\u7f6e\u901a\u77e5\u662f\u5426\u5173\u95ed\uff0c\u4e3a\u7a7a\u65f6\u9ed8\u8ba4\u8fdb\u884c\u901a\u77e5 */
  notify?: AppFeedNotify
}

export interface OpenAppFeedCardButton {
  /** \u8df3\u8f6c URL */
  multi_url?: OpenAppFeedCardUrl
  /** \u4ea4\u4e92\u7c7b\u578b */
  action_type: 'url_page' | 'webhook'
  /** \u6587\u5b57 */
  text: OpenAppFeedCardText
  /** \u6309\u94ae\u7c7b\u578b */
  button_type?: 'default' | 'primary' | 'success'
  /** action \u5b57\u5178 */
  action_map?: Record<string, string>
}

export interface OpenAppFeedCardButtons {
  /** \u6309\u94ae\u7ec4\u5408 */
  buttons: OpenAppFeedCardButton[]
}

export interface OpenAppFeedCardText {
  /** \u6587\u672c */
  text: string
}

export interface OpenAppFeedCardUrl {
  /** \u9ed8\u8ba4 URL */
  url?: string
  /** Android \u5e73\u53f0 URL */
  android_url?: string
  /** iOS \u5e73\u53f0 URL */
  ios_url?: string
  /** PC URL */
  pc_url?: string
}

export interface OpenAppFeedLink {
  /** \u94fe\u63a5 */
  link?: string
}

export interface OpenFailedUserAppFeedCardItem {
  /** \u4e1a\u52a1 ID */
  biz_id: string
  /** \u7528\u6237 ID */
  user_id: string
  /** \u539f\u56e0 */
  reason?: '0' | '1' | '2' | '3' | '4'
}

export interface OpenFeedStatusLabel {
  /** \u6807\u7b7e\u6587\u5b57 */
  text: string
  /** \u6807\u7b7e\u7c7b\u578b */
  type: 'primary' | 'secondary' | 'success' | 'danger'
}

export interface Operator {
  /** \u64cd\u4f5c\u4ebaID */
  operator_id: string
  /** \u64cd\u4f5c\u4eba\u8eab\u4efd\uff0c\u7528\u6237\u6216\u5e94\u7528 */
  operator_type: 'app' | 'user'
}

export interface PatchTag {
  /** tagid */
  id?: string
  /** tag name */
  name?: string
  /** i18n\u540d\u79f0\u96c6\u5408 */
  i18n_names?: TagI18nName[]
}

export interface PatchTagFailReason {
  /** \u540d\u79f0\u91cd\u590d\u7684\u6807\u7b7eid */
  duplicate_id?: string
}

export interface Pin {
  /** Pin\u7684\u6d88\u606fID */
  message_id: string
  /** Pin\u6d88\u606f\u6240\u5728\u7684\u7fa4\u804aID */
  chat_id?: string
  /** Pin\u7684\u64cd\u4f5c\u4ebaID */
  operator_id?: string
  /** Pin\u7684\u64cd\u4f5c\u4ebaID\u7c7b\u578b */
  operator_id_type?: string
  /** Pin\u7684\u521b\u5efa\u65f6\u95f4\uff08\u6beb\u79d2\u7ea7\u65f6\u95f4\u6233\uff09 */
  create_time?: string
}

export interface ReadUser {
  /** \u7528\u6237id\u7c7b\u578b */
  user_id_type: string
  /** \u7528\u6237id */
  user_id: string
  /** \u9605\u8bfb\u65f6\u95f4 */
  timestamp: string
  /** tenant key */
  tenant_key?: string
}

export interface ResourceAcceptor {
  /** \u8d44\u6e90\u5904\u7406\u7c7b\u578b */
  processing_type: '1' | '2' | '3'
  /** \u8f6c\u79fb\u8d44\u6e90\u65f6\uff0c\u8d44\u6e90\u63a5\u6536\u8005 */
  acceptor_user_id?: string
}

export interface RestrictedModeSetting {
  /** \u9632\u6cc4\u5bc6\u6a21\u5f0f\u662f\u5426\u5f00\u542f */
  status?: boolean
  /** \u5141\u8bb8\u622a\u5c4f\u5f55\u5c4f */
  screenshot_has_permission_setting?: 'all_members' | 'not_anyone'
  /** \u5141\u8bb8\u4e0b\u8f7d\u6d88\u606f\u4e2d\u56fe\u7247\u3001\u89c6\u9891\u548c\u6587\u4ef6 */
  download_has_permission_setting?: 'all_members' | 'not_anyone'
  /** \u5141\u8bb8\u590d\u5236\u548c\u8f6c\u53d1\u6d88\u606f */
  message_has_permission_setting?: 'all_members' | 'not_anyone'
}

export interface Scope {
  /** \u6743\u9650\u540d\u79f0\uff0c\u5f62\u5982 user.phone:readonly */
  scope_name: string
  /** \u79df\u6237\u5e94\u7528\u6743\u9650\u6388\u4e88\u72b6\u6001 */
  grant_status: 1 | 2
  /** \u6743\u9650\u7684\u8eab\u4efd\u7c7b\u578b\uff0c\u5f62\u5982 user(\u7528\u6237\u8eab\u4efd)\u3001tenant(\u5e94\u7528\u8eab\u4efd) */
  scope_type?: 'tenant' | 'user'
}

export interface Sender {
  /** \u8be5\u5b57\u6bb5\u6807\u8bc6\u53d1\u9001\u8005\u7684id */
  id: string
  /** \u8be5\u5b57\u6bb5\u6807\u8bc6\u53d1\u9001\u8005\u7684id\u7c7b\u578b */
  id_type: string
  /** \u8be5\u5b57\u6bb5\u6807\u8bc6\u53d1\u9001\u8005\u7684\u7c7b\u578b */
  sender_type: string
  /** tenant key */
  tenant_key?: string
}

export interface TagI18nName {
  /** \u8bed\u8a00 */
  locale: string
  /** \u540d\u79f0 */
  name?: string
}

export interface TagInfo {
  /** id */
  id?: string
  /** \u6807\u7b7e\u7c7b\u578b */
  tag_type?: string
  /** name */
  name?: string
  /** i18n name */
  i18n_names?: TagI18nName[]
  /** \u521b\u5efa\u65f6\u95f4 */
  create_time?: string
  /** \u66f4\u65b0\u65f6\u95f4 */
  update_time?: string
}

export interface TagInfoWithBindVersion {
  /** \u6807\u7b7e\u5185\u5bb9 */
  tag_info?: TagInfo
  /** \u7ed1\u5b9a\u65f6\u95f4 */
  bind_version?: string
}

export interface Unit {
  /** \u5355\u4f4d\u7684\u81ea\u5b9a\u4e49ID */
  unit_id: string
  /** \u5355\u4f4d\u7684\u540d\u5b57 */
  name: string
  /** \u5355\u4f4d\u7684\u7c7b\u578b */
  unit_type: string
}

export interface UnitDepartment {
  /** \u5355\u4f4dID */
  unit_id: string
  /** \u90e8\u95e8ID */
  department_id: string
}

export interface User {
  /** \u7528\u6237\u7684union_id */
  union_id?: string
  /** \u79df\u6237\u5185\u7528\u6237\u7684\u552f\u4e00\u6807\u8bc6 */
  user_id?: string
  /** \u7528\u6237\u7684open_id */
  open_id?: string
  /** \u7528\u6237\u540d */
  name: string
  /** \u82f1\u6587\u540d */
  en_name?: string
  /** \u522b\u540d */
  nickname?: string
  /** \u90ae\u7bb1 */
  email?: string
  /** \u624b\u673a\u53f7 */
  mobile: string
  /** \u624b\u673a\u53f7\u7801\u53ef\u89c1\u6027\uff0ctrue \u4e3a\u53ef\u89c1\uff0cfalse \u4e3a\u4e0d\u53ef\u89c1\uff0c\u76ee\u524d\u9ed8\u8ba4\u4e3a true\u3002\u4e0d\u53ef\u89c1\u65f6\uff0c\u7ec4\u7ec7\u5458\u5de5\u5c06\u65e0\u6cd5\u67e5\u770b\u8be5\u5458\u5de5\u7684\u624b\u673a\u53f7\u7801 */
  mobile_visible?: boolean
  /** \u6027\u522b */
  gender?: 0 | 1 | 2 | 3
  /** \u5934\u50cf\u7684\u6587\u4ef6Key */
  avatar_key?: string
  /** \u7528\u6237\u5934\u50cf\u4fe1\u606f */
  avatar?: AvatarInfo
  /** \u7528\u6237\u72b6\u6001 */
  status?: UserStatus
  /** \u7528\u6237\u6240\u5c5e\u90e8\u95e8\u7684ID\u5217\u8868 */
  department_ids?: string[]
  /** \u7528\u6237\u7684\u76f4\u63a5\u4e3b\u7ba1\u7684\u7528\u6237ID */
  leader_user_id?: string
  /** \u57ce\u5e02 */
  city?: string
  /** \u56fd\u5bb6 */
  country?: string
  /** \u5de5\u4f4d */
  work_station?: string
  /** \u5165\u804c\u65f6\u95f4 */
  join_time?: number
  /** \u662f\u5426\u662f\u79df\u6237\u8d85\u7ea7\u7ba1\u7406\u5458 */
  is_tenant_manager?: boolean
  /** \u5de5\u53f7 */
  employee_no?: string
  /** \u5458\u5de5\u7c7b\u578b */
  employee_type?: number
  /** \u7528\u6237\u6392\u5e8f\u4fe1\u606f */
  orders?: UserOrder[]
  /** \u81ea\u5b9a\u4e49\u5c5e\u6027 */
  custom_attrs?: UserCustomAttr[]
  /** \u4f01\u4e1a\u90ae\u7bb1 */
  enterprise_email?: string
  /** \u804c\u52a1 */
  job_title?: string
  /** \u662f\u5426\u51bb\u7ed3\u7528\u6237 */
  is_frozen?: boolean
  /** \u6570\u636e\u9a7b\u7559\u5730 */
  geo?: string
  /** \u804c\u7ea7ID */
  job_level_id?: string
  /** \u5e8f\u5217ID */
  job_family_id?: string
  /** \u865a\u7ebf\u4e0a\u7ea7ID */
  dotted_line_leader_user_ids?: string[]
}

export interface UserContactInfo {
  /** \u7528\u6237id\uff0c\u503c\u4e3auser_id_type\u6240\u6307\u5b9a\u7684\u7c7b\u578b\u3002\u5982\u679c\u67e5\u8be2\u7684\u624b\u673a\u53f7\u3001\u90ae\u7bb1\u4e0d\u5b58\u5728\uff0c\u6216\u8005\u65e0\u6743\u9650\u67e5\u770b\u5bf9\u5e94\u7684\u7528\u6237\uff0c\u5219\u6b64\u9879\u4e3a\u7a7a\u3002 */
  user_id?: string
  /** \u624b\u673a\u53f7 */
  mobile?: string
  /** \u90ae\u7bb1 */
  email?: string
  /** \u7528\u6237\u72b6\u6001 */
  status?: UserStatus
}

export interface UserCustomAttr {
  /** \u81ea\u5b9a\u4e49\u5c5e\u6027\u7c7b\u578b */
  type?: string
  /** \u81ea\u5b9a\u4e49\u5c5e\u6027ID */
  id?: string
  /** \u81ea\u5b9a\u4e49\u5c5e\u6027\u53d6\u503c */
  value?: UserCustomAttrValue
}

export interface UserCustomAttrValue {
  /** \u5c5e\u6027\u6587\u672c */
  text?: string
  /** URL */
  url?: string
  /** PC\u4e0a\u7684URL */
  pc_url?: string
  /** \u9009\u9879id\uff0c\u81ea\u5b9a\u4e49\u9009\u9879\u548c\u56fe\u7247\u6b64\u9879\u5fc5\u586b */
  option_id?: string
  /** \u7528\u6237\u4fe1\u606f */
  generic_user?: CustomAttrGenericUser
}

export interface UserDepartmentInfo {
  /** \u5bf9\u5e94\u7684\u90e8\u95e8ID */
  department_id: string
  /** \u7528\u6237\u5728\u90e8\u95e8\u5185\u7684\u6392\u5e8f */
  user_order?: number
  /** \u7528\u6237\u7684\u90e8\u95e8\u95f4\u7684\u6392\u5e8f */
  department_order?: number
}

export interface UserOpenAppFeedCardDeleter {
  /** \u4e1a\u52a1 ID */
  biz_id: string
  /** \u7528\u6237 ID */
  user_id: string
}

export interface UserOpenAppFeedCardUpdater {
  /** \u5e94\u7528\u6d88\u606f\u5361\u7247 */
  app_feed_card: OpenAppFeedCard
  /** \u7528\u6237 id */
  user_id: string
  /** \u66f4\u65b0\u5b57\u6bb5\u5217\u8868 */
  update_fields: ('1' | '2' | '3' | '10' | '11' | '12' | '13' | '101' | '102' | '103')[]
}

export interface UserOrder {
  /** \u6392\u5e8f\u4fe1\u606f\u5bf9\u5e94\u7684\u90e8\u95e8ID */
  department_id?: string
  /** \u7528\u6237\u5728\u90e8\u95e8\u5185\u7684\u6392\u5e8f */
  user_order?: number
  /** \u7528\u6237\u7684\u90e8\u95e8\u95f4\u7684\u6392\u5e8f */
  department_order?: number
  /** \u662f\u5426\u4e3a\u7528\u6237\u4e3b\u90e8\u95e8 */
  is_primary_dept?: boolean
}

export interface UserStatus {
  /** \u662f\u5426\u51bb\u7ed3 */
  is_frozen?: boolean
  /** \u662f\u5426\u79bb\u804c */
  is_resigned?: boolean
  /** \u662f\u5426\u6fc0\u6d3b */
  is_activated?: boolean
  /** \u662f\u5426\u4e3b\u52a8\u9000\u51fa\uff0c\u4e3b\u52a8\u9000\u51fa\u4e00\u6bb5\u65f6\u95f4\u540e\u7528\u6237\u4f1a\u81ea\u52a8\u8f6c\u4e3a\u5df2\u79bb\u804c */
  is_exited?: boolean
  /** \u662f\u5426\u672a\u52a0\u5165\uff0c\u9700\u8981\u7528\u6237\u81ea\u4e3b\u786e\u8ba4\u624d\u80fd\u52a0\u5165\u56e2\u961f */
  is_unjoin?: boolean
}

export interface WorkCity {
  /** \u5de5\u4f5c\u57ce\u5e02ID */
  work_city_id?: string
  /** \u5de5\u4f5c\u57ce\u5e02\u540d\u79f0\u30021-100\u5b57\u7b26\uff0c\u652f\u6301\u4e2d\u3001\u82f1\u6587\u53ca\u7b26\u53f7 */
  name?: string
  /** \u591a\u8bed\u8a00\u5de5\u4f5c\u57ce\u5e02 */
  i18n_name?: I18nContent[]
  /** \u662f\u5426\u542f\u7528 */
  status?: boolean
}
