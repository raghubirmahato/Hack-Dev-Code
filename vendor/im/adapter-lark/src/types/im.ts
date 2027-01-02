/** Retained Feishu OpenAPI declarations from satori@662c3daff128b4b610ebbc393bac388679e60010. */
import type * as Lark from './index.ts'
import { Internal, type Paginated, type Pagination } from '../internal.ts'

declare module '../internal.ts' {
  interface Internal {
    im: Im.Methods
  }
}

export namespace Im {
  export interface Methods {
    message: Message.Methods
    thread: Thread.Methods
    batchMessage: BatchMessage.Methods
    image: Image.Methods
    file: File.Methods
    pin: Pin.Methods
    urlPreview: UrlPreview.Methods
    chat: Chat.Methods
    appFeedCard: AppFeedCard.Methods
    feedCard: FeedCard.Methods
    chatButton: ChatButton.Methods
    bizEntityTagRelation: BizEntityTagRelation.Methods
    tag: Tag.Methods
  }

  export namespace Message {
    export interface Methods {
      resource: Resource.Methods
      reaction: Reaction.Methods
      /**
       * \u53d1\u9001\u6d88\u606f
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/message/create
       */
      create(body: CreateRequest, query?: CreateQuery): Promise<CreateResponse>
      /**
       * \u56de\u590d\u6d88\u606f
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/message/reply
       */
      reply(message_id: string, body: ReplyRequest): Promise<ReplyResponse>
      /**
       * \u7f16\u8f91\u6d88\u606f
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/message/update
       */
      update(message_id: string, body: UpdateRequest): Promise<UpdateResponse>
      /**
       * \u8f6c\u53d1\u6d88\u606f
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/message/forward
       */
      forward(message_id: string, body: ForwardRequest, query?: ForwardQuery): Promise<ForwardResponse>
      /**
       * \u5408\u5e76\u8f6c\u53d1\u6d88\u606f
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/message/merge_forward
       */
      mergeForward(body: MergeForwardRequest, query?: MergeForwardQuery): Promise<MergeForwardResponse>
      /**
       * \u64a4\u56de\u6d88\u606f
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/message/delete
       */
      delete(message_id: string): Promise<void>
      /**
       * \u6dfb\u52a0\u8ddf\u968f\u6c14\u6ce1
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/message/push_follow_up
       */
      pushFollowUp(message_id: string, body: PushFollowUpRequest): Promise<void>
      /**
       * \u67e5\u8be2\u6d88\u606f\u5df2\u8bfb\u4fe1\u606f
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/message/read_users
       */
      readUsers(message_id: string, query?: ReadUsersQuery): Paginated<Lark.ReadUser>
      /**
       * \u83b7\u53d6\u4f1a\u8bdd\u5386\u53f2\u6d88\u606f
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/message/list
       */
      list(query?: ListQuery): Paginated<Lark.Message>
      /**
       * \u83b7\u53d6\u6307\u5b9a\u6d88\u606f\u7684\u5185\u5bb9
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/message/get
       */
      get(message_id: string, query?: GetQuery): Promise<GetResponse>
      /**
       * \u53d1\u9001\u5e94\u7528\u5185\u52a0\u6025
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/message/urgent_app
       */
      urgentApp(message_id: string, body: UrgentAppRequest, query?: UrgentAppQuery): Promise<UrgentAppResponse>
      /**
       * \u53d1\u9001\u77ed\u4fe1\u52a0\u6025
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/message/urgent_sms
       */
      urgentSms(message_id: string, body: UrgentSmsRequest, query?: UrgentSmsQuery): Promise<UrgentSmsResponse>
      /**
       * \u53d1\u9001\u7535\u8bdd\u52a0\u6025
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/message/urgent_phone
       */
      urgentPhone(message_id: string, body: UrgentPhoneRequest, query?: UrgentPhoneQuery): Promise<UrgentPhoneResponse>
      /**
       * \u66f4\u65b0\u5df2\u53d1\u9001\u7684\u6d88\u606f\u5361\u7247
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/message/patch
       */
      patch(message_id: string, body: PatchRequest): Promise<void>
    }

    export interface CreateRequest {
      /** \u4f9d\u636ereceive_id_type\u7684\u503c\uff0c\u586b\u5199\u5bf9\u5e94\u7684\u6d88\u606f\u63a5\u6536\u8005id */
      receive_id: string
      /** \u6d88\u606f\u7c7b\u578b \u5305\u62ec\uff1atext\u3001post\u3001image\u3001file\u3001audio\u3001media\u3001sticker\u3001interactive\u3001share_chat\u3001share_user\u7b49\uff0c\u7c7b\u578b\u5b9a\u4e49\u8bf7\u53c2\u8003[\u53d1\u9001\u6d88\u606fcontent\u8bf4\u660e](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/im-v1/message/create_json) */
      msg_type: string
      /**
       * \u6d88\u606f\u5185\u5bb9\uff0cjson\u7ed3\u6784\u5e8f\u5217\u5316\u540e\u7684\u5b57\u7b26\u4e32\u3002\u4e0d\u540cmsg_type\u5bf9\u5e94\u4e0d\u540c\u5185\u5bb9\u3002\u6d88\u606f\u7c7b\u578b \u5305\u62ec\uff1atext\u3001post\u3001image\u3001file\u3001audio\u3001media\u3001sticker\u3001interactive\u3001share_chat\u3001share_user\u7b49\uff0c\u5177\u4f53\u683c\u5f0f\u8bf4\u660e\u53c2\u8003\uff1a[\u53d1\u9001\u6d88\u606fcontent\u8bf4\u660e](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/im-v1/message/create_json)
       * <b>\u8bf7\u6c42\u4f53\u5927\u5c0f\u9650\u5236</b>\uff1a
       * - \u6587\u672c\u6d88\u606f\u8bf7\u6c42\u4f53\u6700\u5927\u4e0d\u80fd\u8d85\u8fc7150KB
       * - \u5361\u7247\u53ca\u5bcc\u6587\u672c\u6d88\u606f\u8bf7\u6c42\u4f53\u6700\u5927\u4e0d\u80fd\u8d85\u8fc730KB
       */
      content: string
      /** \u7531\u5f00\u53d1\u8005\u751f\u6210\u7684\u552f\u4e00\u5b57\u7b26\u4e32\u5e8f\u5217\uff0c\u7528\u4e8e\u53d1\u9001\u6d88\u606f\u8bf7\u6c42\u53bb\u91cd\uff1b\u6301\u6709\u76f8\u540cuuid\u7684\u8bf7\u6c421\u5c0f\u65f6\u5185\u81f3\u591a\u6210\u529f\u6267\u884c\u4e00\u6b21 */
      uuid?: string
    }

    export interface CreateQuery {
      /** \u6d88\u606f\u63a5\u6536\u8005id\u7c7b\u578b open_id/user_id/union_id/email/chat_id */
      receive_id_type: 'open_id' | 'user_id' | 'union_id' | 'email' | 'chat_id'
    }

    export interface CreateResponse {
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
      sender?: Lark.Sender
      /** \u6d88\u606f\u5185\u5bb9,json\u7ed3\u6784 */
      body?: Lark.MessageBody
      /** \u88ab\u827e\u7279\u7684\u4eba\u6216\u5e94\u7528\u7684id */
      mentions?: Lark.Mention[]
      /** \u5408\u5e76\u6d88\u606f\u7684\u4e0a\u4e00\u5c42\u7ea7\u6d88\u606fid open_message_id */
      upper_message_id?: string
    }

    export interface ReplyRequest {
      /** \u6d88\u606f\u5185\u5bb9 json \u683c\u5f0f\uff0c\u683c\u5f0f\u8bf4\u660e\u53c2\u8003: [\u53d1\u9001\u6d88\u606fcontent\u8bf4\u660e](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/im-v1/message/create_json) */
      content: string
      /** \u6d88\u606f\u7c7b\u578b\uff0c\u5305\u62ec\uff1atext\u3001post\u3001image\u3001file\u3001audio\u3001media\u3001sticker\u3001interactive\u3001share_card\u3001share_user */
      msg_type: string
      /** \u662f\u5426\u4ee5\u8bdd\u9898\u5f62\u5f0f\u56de\u590d\uff1b\u82e5\u7fa4\u804a\u5df2\u7ecf\u662f\u8bdd\u9898\u6a21\u5f0f\uff0c\u5219\u81ea\u52a8\u56de\u590d\u8be5\u6761\u6d88\u606f\u6240\u5728\u7684\u8bdd\u9898 */
      reply_in_thread?: boolean
      /** \u7531\u5f00\u53d1\u8005\u751f\u6210\u7684\u552f\u4e00\u5b57\u7b26\u4e32\u5e8f\u5217\uff0c\u7528\u4e8e\u56de\u590d\u6d88\u606f\u8bf7\u6c42\u53bb\u91cd\uff1b\u6301\u6709\u76f8\u540cuuid\u7684\u8bf7\u6c421\u5c0f\u65f6\u5185\u81f3\u591a\u6210\u529f\u6267\u884c\u4e00\u6b21 */
      uuid?: string
    }

    export interface ReplyResponse {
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
      sender?: Lark.Sender
      /** \u6d88\u606f\u5185\u5bb9,json\u7ed3\u6784 */
      body?: Lark.MessageBody
      /** \u88ab\u827e\u7279\u7684\u4eba\u6216\u5e94\u7528\u7684id */
      mentions?: Lark.Mention[]
      /** \u5408\u5e76\u6d88\u606f\u7684\u4e0a\u4e00\u5c42\u7ea7\u6d88\u606fid open_message_id */
      upper_message_id?: string
    }

    export interface UpdateRequest {
      /** \u6d88\u606f\u7684\u7c7b\u578b\uff0c\u4ec5\u652f\u6301\u6587\u672c(text)\u548c\u5bcc\u6587\u672c(post)\u7c7b\u578b */
      msg_type: string
      /** \u6d88\u606f\u5185\u5bb9\uff0cJSON \u683c\u5f0f */
      content: string
    }

    export interface UpdateResponse {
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
      sender?: Lark.Sender
      /** \u6d88\u606f\u5185\u5bb9,json\u7ed3\u6784 */
      body?: Lark.MessageBody
      /** \u88ab\u827e\u7279\u7684\u4eba\u6216\u5e94\u7528\u7684id */
      mentions?: Lark.Mention[]
      /** \u5408\u5e76\u6d88\u606f\u7684\u4e0a\u4e00\u5c42\u7ea7\u6d88\u606fid open_message_id */
      upper_message_id?: string
    }

    export interface ForwardRequest {
      /** \u4f9d\u636ereceive_id_type\u7684\u503c\uff0c\u586b\u5199\u5bf9\u5e94\u7684\u8f6c\u53d1\u76ee\u6807\u7684ID */
      receive_id: string
    }

    export interface ForwardQuery {
      /** \u6d88\u606f\u63a5\u6536\u8005id\u7c7b\u578b open_id/user_id/union_id/email/chat_id */
      receive_id_type: 'open_id' | 'user_id' | 'union_id' | 'email' | 'chat_id' | 'thread_id'
      /** \u7531\u5f00\u53d1\u8005\u751f\u6210\u7684\u552f\u4e00\u5b57\u7b26\u4e32\u5e8f\u5217\uff0c\u7528\u4e8e\u8f6c\u53d1\u6d88\u606f\u8bf7\u6c42\u53bb\u91cd\uff1b\u6301\u6709\u76f8\u540cuuid\u7684\u8bf7\u6c42\u57281\u5c0f\u65f6\u5185\u5411\u540c\u4e00\u4e2a\u76ee\u6807\u7684\u8f6c\u53d1\u53ea\u53ef\u6210\u529f\u4e00\u6b21\u3002 */
      uuid?: string
    }

    export interface ForwardResponse {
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
      sender?: Lark.Sender
      /** \u6d88\u606f\u5185\u5bb9,json\u7ed3\u6784 */
      body?: Lark.MessageBody
      /** \u88ab\u827e\u7279\u7684\u4eba\u6216\u5e94\u7528\u7684id */
      mentions?: Lark.Mention[]
      /** \u5408\u5e76\u6d88\u606f\u7684\u4e0a\u4e00\u5c42\u7ea7\u6d88\u606fid open_message_id */
      upper_message_id?: string
    }

    export interface MergeForwardRequest {
      /** \u4f9d\u636ereceive_id_type\u7684\u503c\uff0c\u586b\u5199\u5bf9\u5e94\u7684\u8f6c\u53d1\u76ee\u6807\u7684ID */
      receive_id: string
      /** \u8981\u8f6c\u53d1\u7684\u6d88\u606fID\u5217\u8868 */
      message_id_list: string[]
    }

    export interface MergeForwardQuery {
      /** \u6d88\u606f\u63a5\u6536\u8005id\u7c7b\u578b open_id/user_id/union_id/email/chat_id */
      receive_id_type: 'open_id' | 'user_id' | 'union_id' | 'email' | 'chat_id' | 'thread_id'
      /** \u7531\u5f00\u53d1\u8005\u751f\u6210\u7684\u552f\u4e00\u5b57\u7b26\u4e32\u5e8f\u5217\uff0c\u7528\u4e8e\u8f6c\u53d1\u6d88\u606f\u8bf7\u6c42\u53bb\u91cd\uff1b\u6301\u6709\u76f8\u540cuuid\u7684\u8bf7\u6c42\u57281\u5c0f\u65f6\u5185\u5411\u540c\u4e00\u4e2a\u76ee\u6807\u7684\u8f6c\u53d1\u53ea\u53ef\u6210\u529f\u4e00\u6b21\u3002 */
      uuid?: string
    }

    export interface MergeForwardResponse {
      /** \u5408\u5e76\u8f6c\u53d1\u751f\u6210\u7684\u65b0\u6d88\u606f */
      message?: Lark.Message
      /** \u65e0\u6548\u7684\u6d88\u606fID\u5217\u8868 */
      invalid_message_id_list?: string[]
    }

    export interface PushFollowUpRequest {
      /** follow up\u5217\u8868 */
      follow_ups: Lark.FollowUp[]
    }

    export interface ReadUsersQuery extends Pagination {
      /** \u6b64\u6b21\u8c03\u7528\u4e2d\u4f7f\u7528\u7684\u7528\u6237ID\u7684\u7c7b\u578b */
      user_id_type: 'user_id' | 'union_id' | 'open_id'
    }

    export interface ListQuery extends Pagination {
      /** \u5bb9\u5668\u7c7b\u578b \uff0c\u76ee\u524d\u53ef\u9009\u503c\u4ec5\u6709"chat"\uff0c\u5305\u542b\u5355\u804a\uff08p2p\uff09\u548c\u7fa4\u804a\uff08group\uff09 */
      container_id_type: string
      /** \u5bb9\u5668\u7684id\uff0c\u5373chat\u7684id\uff0c\u8be6\u60c5\u53c2\u89c1[\u7fa4ID \u8bf4\u660e](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/chat-id-description) */
      container_id: string
      /** \u5386\u53f2\u4fe1\u606f\u7684\u8d77\u59cb\u65f6\u95f4\uff08\u79d2\u7ea7\u65f6\u95f4\u6233\uff09 */
      start_time?: string
      /** \u5386\u53f2\u4fe1\u606f\u7684\u7ed3\u675f\u65f6\u95f4\uff08\u79d2\u7ea7\u65f6\u95f4\u6233\uff09 */
      end_time?: string
      /** \u6d88\u606f\u6392\u5e8f\u65b9\u5f0f */
      sort_type?: 'ByCreateTimeAsc' | 'ByCreateTimeDesc'
    }

    export interface GetQuery {
      /** \u6b64\u6b21\u8c03\u7528\u4e2d\u4f7f\u7528\u7684\u7528\u6237ID\u7684\u7c7b\u578b */
      user_id_type?: 'user_id' | 'union_id' | 'open_id'
    }

    export interface GetResponse {
      /** message[] */
      items?: Lark.Message[]
    }

    export interface UrgentAppRequest {
      /** \u8be5\u5b57\u6bb5\u6807\u8bc6\u76ee\u6807\u7528\u6237\u7684id\u7c7b\u578b */
      user_id_list: string[]
    }

    export interface UrgentAppQuery {
      /** \u6b64\u6b21\u8c03\u7528\u4e2d\u4f7f\u7528\u7684\u7528\u6237ID\u7684\u7c7b\u578b */
      user_id_type: 'user_id' | 'union_id' | 'open_id'
    }

    export interface UrgentAppResponse {
      /** \u65e0\u6548\u7684\u7528\u6237id */
      invalid_user_id_list: string[]
    }

    export interface UrgentSmsRequest {
      /** \u8be5\u5b57\u6bb5\u6807\u8bc6\u76ee\u6807\u7528\u6237\u7684id\u7c7b\u578b */
      user_id_list: string[]
    }

    export interface UrgentSmsQuery {
      /** \u6b64\u6b21\u8c03\u7528\u4e2d\u4f7f\u7528\u7684\u7528\u6237ID\u7684\u7c7b\u578b */
      user_id_type: 'user_id' | 'union_id' | 'open_id'
    }

    export interface UrgentSmsResponse {
      /** \u65e0\u6548\u7684\u7528\u6237id */
      invalid_user_id_list: string[]
    }

    export interface UrgentPhoneRequest {
      /** \u8be5\u5b57\u6bb5\u6807\u8bc6\u76ee\u6807\u7528\u6237\u7684id\u7c7b\u578b */
      user_id_list: string[]
    }

    export interface UrgentPhoneQuery {
      /** \u6b64\u6b21\u8c03\u7528\u4e2d\u4f7f\u7528\u7684\u7528\u6237ID\u7684\u7c7b\u578b */
      user_id_type: 'user_id' | 'union_id' | 'open_id'
    }

    export interface UrgentPhoneResponse {
      /** \u65e0\u6548\u7684\u7528\u6237id */
      invalid_user_id_list: string[]
    }

    export interface PatchRequest {
      /** \u6d88\u606f\u5185\u5bb9 json \u683c\u5f0f\uff0c[\u53d1\u9001\u6d88\u606f content \u8bf4\u660e](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/im-v1/message/create_json)\uff0c\u53c2\u8003\u6587\u6863\u4e2d\u7684\u5361\u7247\u683c\u5f0f */
      content: string
    }

    export namespace Resource {
      export interface Methods {
        /**
         * \u83b7\u53d6\u6d88\u606f\u4e2d\u7684\u8d44\u6e90\u6587\u4ef6
         * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/message-resource/get
         */
        get(message_id: string, file_key: string, query?: GetQuery): Promise<ArrayBuffer>
      }

      export interface GetQuery {
        /** \u8d44\u6e90\u7c7b\u578b\uff0c\u53ef\u9009"image, file“\uff1b image\u5bf9\u5e94\u6d88\u606f\u4e2d\u7684 \u56fe\u7247\uff0c\u5bcc\u6587\u672c\u6d88\u606f\u4e2d\u7684\u56fe\u7247\u3002  file\u5bf9\u5e94\u6d88\u606f\u4e2d\u7684 \u6587\u4ef6\u3001\u97f3\u9891\u3001\u89c6\u9891\u3001\uff08\u8868\u60c5\u5305\u9664\u5916\uff09 */
        type: string
      }
    }

    export namespace Reaction {
      export interface Methods {
        /**
         * \u6dfb\u52a0\u6d88\u606f\u8868\u60c5\u56de\u590d
         * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/message-reaction/create
         */
        create(message_id: string, body: CreateRequest): Promise<CreateResponse>
        /**
         * \u83b7\u53d6\u6d88\u606f\u8868\u60c5\u56de\u590d
         * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/message-reaction/list
         */
        list(message_id: string, query?: ListQuery): Paginated<Lark.MessageReaction>
        /**
         * \u5220\u9664\u6d88\u606f\u8868\u60c5\u56de\u590d
         * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/message-reaction/delete
         */
        delete(message_id: string, reaction_id: string): Promise<DeleteResponse>
      }

      export interface CreateRequest {
        /** reaction\u8d44\u6e90\u7c7b\u578b */
        reaction_type: Lark.Emoji
      }

      export interface CreateResponse {
        /** reaction\u8d44\u6e90ID */
        reaction_id?: string
        /** \u6dfb\u52a0reaction\u7684\u64cd\u4f5c\u4eba */
        operator?: Lark.Operator
        /** reaction\u52a8\u4f5c\u7684\u7684unix timestamp(\u5355\u4f4d:ms) */
        action_time?: string
        /** reaction\u8d44\u6e90\u7c7b\u578b */
        reaction_type?: Lark.Emoji
      }

      export interface ListQuery extends Pagination {
        /**
         * \u5f85\u67e5\u8be2\u6d88\u606freaction\u7684\u7c7b\u578b[emoji\u7c7b\u578b\u5217\u4e3e](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/message-reaction/emojis-introduce)\u3002
         * - \u4e0d\u4f20\u5165\u8be5\u53c2\u6570\uff0c\u8868\u793a\u62c9\u53d6\u6240\u6709\u7c7b\u578breaction
         */
        reaction_type?: string
        /** \u5f53\u64cd\u4f5c\u4eba\u4e3a\u7528\u6237\u65f6\u8fd4\u56de\u7528\u6237ID\u7684\u7c7b\u578b */
        user_id_type?: 'open_id' | 'union_id' | 'user_id'
      }

      export interface DeleteResponse {
        /** reaction\u8d44\u6e90ID */
        reaction_id?: string
        /** \u6dfb\u52a0reaction\u7684\u64cd\u4f5c\u4eba */
        operator?: Lark.Operator
        /** reaction\u52a8\u4f5c\u7684\u7684unix timestamp(\u5355\u4f4d:ms) */
        action_time?: string
        /** reaction\u8d44\u6e90\u7c7b\u578b */
        reaction_type?: Lark.Emoji
      }
    }
  }

  export namespace Thread {
    export interface Methods {
      /**
       * \u8f6c\u53d1\u8bdd\u9898
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/thread/forward
       */
      forward(thread_id: string, body: ForwardRequest, query?: ForwardQuery): Promise<ForwardResponse>
    }

    export interface ForwardRequest {
      /** \u4f9d\u636ereceive_id_type\u7684\u503c\uff0c\u586b\u5199\u5bf9\u5e94\u7684\u8f6c\u53d1\u76ee\u6807\u7684ID */
      receive_id: string
    }

    export interface ForwardQuery {
      /** \u6d88\u606f\u63a5\u6536\u8005id\u7c7b\u578b open_id/user_id/union_id/email/chat_id/thread_id */
      receive_id_type: 'open_id' | 'user_id' | 'union_id' | 'email' | 'chat_id' | 'thread_id'
      /** \u7531\u5f00\u53d1\u8005\u751f\u6210\u7684\u552f\u4e00\u5b57\u7b26\u4e32\u5e8f\u5217\uff0c\u7528\u4e8e\u8f6c\u53d1\u6d88\u606f\u8bf7\u6c42\u53bb\u91cd\uff1b\u6301\u6709\u76f8\u540cuuid\u7684\u8bf7\u6c42\u57281\u5c0f\u65f6\u5185\u5411\u540c\u4e00\u4e2a\u76ee\u6807\u7684\u8f6c\u53d1\u53ea\u53ef\u6210\u529f\u4e00\u6b21\u3002 */
      uuid?: string
    }

    export interface ForwardResponse {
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
      sender?: Lark.Sender
      /** \u6d88\u606f\u5185\u5bb9,json\u7ed3\u6784 */
      body?: Lark.MessageBody
      /** \u88ab\u827e\u7279\u7684\u4eba\u6216\u5e94\u7528\u7684id */
      mentions?: Lark.Mention[]
      /** \u5408\u5e76\u6d88\u606f\u7684\u4e0a\u4e00\u5c42\u7ea7\u6d88\u606fid open_message_id */
      upper_message_id?: string
    }
  }

  export namespace BatchMessage {
    export interface Methods {
      /**
       * \u6279\u91cf\u64a4\u56de\u6d88\u606f
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/batch_message/delete
       */
      delete(batch_message_id: string): Promise<void>
      /**
       * \u67e5\u8be2\u6279\u91cf\u6d88\u606f\u63a8\u9001\u548c\u9605\u8bfb\u4eba\u6570
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/batch_message/read_user
       */
      readUser(batch_message_id: string): Promise<ReadUserResponse>
      /**
       * \u67e5\u8be2\u6279\u91cf\u6d88\u606f\u6574\u4f53\u8fdb\u5ea6
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/batch_message/get_progress
       */
      getProgress(batch_message_id: string): Promise<GetProgressResponse>
    }

    export interface ReadUserResponse {
      read_user?: Lark.BatchMessageReadUser
    }

    export interface GetProgressResponse {
      /** \u6d88\u606f\u53d1\u9001\u8fdb\u5ea6 */
      batch_message_send_progress?: Lark.BatchMessageSendProgress
      /** \u6d88\u606f\u64a4\u56de\u8fdb\u5ea6 */
      batch_message_recall_progress?: Lark.BatchMessageRecallProgress
    }
  }

  export namespace Image {
    export interface Methods {
      /**
       * \u4e0a\u4f20\u56fe\u7247
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/image/create
       */
      create(form: CreateForm): Promise<CreateResponse>
      /**
       * \u4e0b\u8f7d\u56fe\u7247
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/image/get
       */
      get(image_key: string): Promise<ArrayBuffer>
    }

    export interface CreateForm {
      /** \u56fe\u7247\u7c7b\u578b */
      image_type: 'message' | 'avatar'
      /**
       * \u56fe\u7247\u5185\u5bb9
       * **\u6ce8\u610f\uff1a** \u4e0a\u4f20\u7684\u56fe\u7247\u5927\u5c0f\u4e0d\u80fd\u8d85\u8fc710MB
       */
      image: Blob
    }

    export interface CreateResponse {
      /** \u56fe\u7247\u7684key */
      image_key?: string
    }
  }

  export namespace File {
    export interface Methods {
      /**
       * \u4e0a\u4f20\u6587\u4ef6
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/file/create
       */
      create(form: CreateForm): Promise<CreateResponse>
      /**
       * \u4e0b\u8f7d\u6587\u4ef6
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/file/get
       */
      get(file_key: string): Promise<ArrayBuffer>
    }

    export interface CreateForm {
      /** \u6587\u4ef6\u7c7b\u578b */
      file_type: 'opus' | 'mp4' | 'pdf' | 'doc' | 'xls' | 'ppt' | 'stream'
      /** \u5e26\u540e\u7f00\u7684\u6587\u4ef6\u540d */
      file_name: string
      /** \u6587\u4ef6\u7684\u65f6\u957f\uff08\u89c6\u9891\uff0c\u97f3\u9891\uff09\uff0c\u5355\u4f4d:\u6beb\u79d2\u3002\u4e0d\u586b\u5145\u65f6\u65e0\u6cd5\u663e\u793a\u5177\u4f53\u65f6\u957f\u3002 */
      duration?: number
      /** \u6587\u4ef6\u5185\u5bb9 */
      file: Blob
    }

    export interface CreateResponse {
      /** \u6587\u4ef6\u7684key */
      file_key?: string
    }
  }

  export namespace Pin {
    export interface Methods {
      /**
       * Pin \u6d88\u606f
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/pin/create
       */
      create(body: CreateRequest): Promise<CreateResponse>
      /**
       * \u79fb\u9664 Pin \u6d88\u606f
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/pin/delete
       */
      delete(message_id: string): Promise<void>
      /**
       * \u83b7\u53d6\u7fa4\u5185 Pin \u6d88\u606f
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/pin/list
       */
      list(query?: ListQuery): Paginated<Lark.Pin>
    }

    export interface CreateRequest {
      /** \u5f85Pin\u7684\u6d88\u606fID */
      message_id: string
    }

    export interface CreateResponse {
      pin?: Lark.Pin
    }

    export interface ListQuery extends Pagination {
      /** \u5f85\u83b7\u53d6Pin\u6d88\u606f\u7684Chat ID */
      chat_id: string
      /** Pin\u4fe1\u606f\u7684\u8d77\u59cb\u65f6\u95f4\uff08\u6beb\u79d2\u7ea7\u65f6\u95f4\u6233\uff09 */
      start_time?: string
      /** Pin\u4fe1\u606f\u7684\u7ed3\u675f\u65f6\u95f4\uff08\u6beb\u79d2\u7ea7\u65f6\u95f4\u6233\uff09 */
      end_time?: string
    }
  }

  export namespace UrlPreview {
    export interface Methods {
      /**
       * \u66f4\u65b0 URL \u9884\u89c8
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/group/im-v2/url_preview/batch_update
       */
      batchUpdate(body: BatchUpdateRequest): Promise<void>
    }

    export interface BatchUpdateRequest {
      /** URL\u9884\u89c8\u7684token\u5217\u8868 */
      preview_tokens: string[]
      /** \u9700\u8981\u66f4\u65b0URL\u9884\u89c8\u7684\u7528\u6237open_id\u3002\u82e5\u4e0d\u4f20\uff0c\u5219\u9ed8\u8ba4\u66f4\u65b0URL\u6240\u5728\u4f1a\u8bdd\u6210\u5458\uff1b\u82e5\u7528\u6237\u4e0d\u5728URL\u6240\u5728\u4f1a\u8bdd\uff0c\u5219\u65e0\u6cd5\u66f4\u65b0\u8be5\u7528\u6237 */
      open_ids?: string[]
    }
  }

  export namespace Chat {
    export interface Methods {
      moderation: Moderation.Methods
      topNotice: TopNotice.Methods
      managers: Managers.Methods
      members: Members.Methods
      announcement: Announcement.Methods
      tab: Tab.Methods
      menuTree: MenuTree.Methods
      menuItem: MenuItem.Methods
      /**
       * \u521b\u5efa\u7fa4
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/chat/create
       */
      create(body: CreateRequest, query?: CreateQuery): Promise<CreateResponse>
      /**
       * \u89e3\u6563\u7fa4
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/chat/delete
       */
      delete(chat_id: string): Promise<void>
      /**
       * \u66f4\u65b0\u7fa4\u4fe1\u606f
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/chat/update
       */
      update(chat_id: string, body: UpdateRequest, query?: UpdateQuery): Promise<void>
      /**
       * \u83b7\u53d6\u7fa4\u4fe1\u606f
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/chat/get
       */
      get(chat_id: string, query?: GetQuery): Promise<GetResponse>
      /**
       * \u83b7\u53d6\u7528\u6237\u6216\u673a\u5668\u4eba\u6240\u5728\u7684\u7fa4\u5217\u8868
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/chat/list
       */
      list(query?: ListQuery): Paginated<Lark.ListChat>
      /**
       * \u641c\u7d22\u5bf9\u7528\u6237\u6216\u673a\u5668\u4eba\u53ef\u89c1\u7684\u7fa4\u5217\u8868
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/chat/search
       */
      search(query?: SearchQuery): Paginated<Lark.ListChat>
      /**
       * \u83b7\u53d6\u7fa4\u5206\u4eab\u94fe\u63a5
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/chat/link
       */
      link(chat_id: string, body: LinkRequest): Promise<LinkResponse>
    }

    export interface CreateRequest {
      /** \u7fa4\u5934\u50cf\u5bf9\u5e94\u7684 Image Key\uff0c\u53ef\u901a\u8fc7[\u4e0a\u4f20\u56fe\u7247](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/image/create)\u83b7\u53d6\uff08\u6ce8\u610f\uff1a\u4e0a\u4f20\u56fe\u7247\u7684 ==image_type== \u9700\u8981\u6307\u5b9a\u4e3a ==avatar==\uff09 */
      avatar?: string
      /**
       * \u7fa4\u540d\u79f0
       * **\u6ce8\u610f\uff1a** \u516c\u5f00\u7fa4\u540d\u79f0\u7684\u957f\u5ea6\u4e0d\u5f97\u5c11\u4e8e2\u4e2a\u5b57\u7b26
       */
      name?: string
      /** \u7fa4\u63cf\u8ff0 */
      description?: string
      /** \u7fa4\u56fd\u9645\u5316\u540d\u79f0 */
      i18n_names?: Lark.I18nNames
      /**
       * \u521b\u5efa\u7fa4\u65f6\u6307\u5b9a\u7684\u7fa4\u4e3b\uff0c\u4e0d\u586b\u65f6\u6307\u5b9a\u5efa\u7fa4\u7684\u673a\u5668\u4eba\u4e3a\u7fa4\u4e3b\u3002
       * \u7fa4\u4e3b ID\uff0cID\u503c\u4e0e\u67e5\u8be2\u53c2\u6570\u4e2d\u7684 user_id_type \u5bf9\u5e94\u3002
       * \u4e0d\u540c ID \u7684\u8bf4\u660e\u53c2\u89c1 [\u7528\u6237\u76f8\u5173\u7684 ID \u6982\u5ff5](https://open.feishu.cn/document/home/user-identity-introduction/introduction)
       */
      owner_id?: string
      /** \u521b\u5efa\u7fa4\u65f6\u9080\u8bf7\u7684\u7fa4\u6210\u5458\uff0cid \u7c7b\u578b\u4e3a user_id_type */
      user_id_list?: string[]
      /**
       * \u521b\u5efa\u7fa4\u65f6\u9080\u8bf7\u7684\u7fa4\u673a\u5668\u4eba
       * **\u6ce8\u610f\uff1a** \u62c9\u673a\u5668\u4eba\u5165\u7fa4\u8bf7\u4f7f\u7528 ==app_id==
       */
      bot_id_list?: string[]
      /** \u7fa4\u6d88\u606f\u6a21\u5f0f */
      group_message_type?: 'chat' | 'thread'
      /**
       * \u7fa4\u6a21\u5f0f
       * **\u53ef\u9009\u503c\u6709**\uff1a
       * - `group`\uff1a\u7fa4\u7ec4
       */
      chat_mode?: string
      /**
       * \u7fa4\u7c7b\u578b
       * **\u53ef\u9009\u503c\u6709**\uff1a
       * - `private`\uff1a\u79c1\u6709\u7fa4
       * - `public`\uff1a\u516c\u5f00\u7fa4
       */
      chat_type?: string
      /**
       * \u5165\u7fa4\u6d88\u606f\u53ef\u89c1\u6027
       * **\u53ef\u9009\u503c\u6709**\uff1a
       * - `only_owner`\uff1a\u4ec5\u7fa4\u4e3b\u548c\u7ba1\u7406\u5458\u53ef\u89c1
       * - `all_members`\uff1a\u6240\u6709\u6210\u5458\u53ef\u89c1
       * - `not_anyone`\uff1a\u4efb\u4f55\u4eba\u5747\u4e0d\u53ef\u89c1
       */
      join_message_visibility?: string
      /**
       * \u9000\u7fa4\u6d88\u606f\u53ef\u89c1\u6027
       * **\u53ef\u9009\u503c\u6709**\uff1a
       * - `only_owner`\uff1a\u4ec5\u7fa4\u4e3b\u548c\u7ba1\u7406\u5458\u53ef\u89c1
       * - `all_members`\uff1a\u6240\u6709\u6210\u5458\u53ef\u89c1
       * - `not_anyone`\uff1a\u4efb\u4f55\u4eba\u5747\u4e0d\u53ef\u89c1
       */
      leave_message_visibility?: string
      /**
       * \u52a0\u7fa4\u5ba1\u6279
       * **\u53ef\u9009\u503c\u6709**\uff1a
       * - `no_approval_required`\uff1a\u65e0\u9700\u5ba1\u6279
       * - `approval_required`\uff1a\u9700\u8981\u5ba1\u6279
       */
      membership_approval?: string
      /** \u9632\u6cc4\u5bc6\u6a21\u5f0f\u8bbe\u7f6e */
      restricted_mode_setting?: Lark.RestrictedModeSetting
      /** \u8c01\u53ef\u4ee5\u52a0\u6025 */
      urgent_setting?: 'only_owner' | 'all_members'
      /** \u8c01\u53ef\u4ee5\u53d1\u8d77\u89c6\u9891\u4f1a\u8bae */
      video_conference_setting?: 'only_owner' | 'all_members'
      /** \u8c01\u53ef\u4ee5\u7f16\u8f91\u7fa4\u4fe1\u606f */
      edit_permission?: 'only_owner' | 'all_members'
      /** \u9690\u85cf\u7fa4\u6210\u5458\u4eba\u6570\u8bbe\u7f6e */
      hide_member_count_setting?: 'all_members' | 'only_owner'
    }

    export interface CreateQuery {
      /** \u6b64\u6b21\u8c03\u7528\u4e2d\u4f7f\u7528\u7684\u7528\u6237ID\u7684\u7c7b\u578b */
      user_id_type?: 'user_id' | 'union_id' | 'open_id'
      /** \u5982\u679c\u9009\u62e9\u4e86\u8bbe\u7f6e\u7fa4\u4e3b\u4e3a\u6307\u5b9a\u7528\u6237\uff0c\u53ef\u4ee5\u9009\u62e9\u662f\u5426\u540c\u65f6\u8bbe\u7f6e\u521b\u5efa\u6b64\u7fa4\u7684\u673a\u5668\u4eba\u4e3a\u7ba1\u7406\u5458\uff0c\u6b64\u6807\u5fd7\u4f4d\u7528\u4e8e\u6807\u8bb0\u662f\u5426\u8bbe\u7f6e\u521b\u5efa\u7fa4\u7684\u673a\u5668\u4eba\u4e3a\u7ba1\u7406\u5458 */
      set_bot_manager?: boolean
      /** \u7531\u5f00\u53d1\u8005\u751f\u6210\u7684\u552f\u4e00\u5b57\u7b26\u4e32\u5e8f\u5217\uff0c\u7528\u4e8e\u521b\u5efa\u7fa4\u7ec4\u8bf7\u6c42\u53bb\u91cd\uff1b\u6301\u6709\u76f8\u540cuuid\u7684\u8bf7\u6c4210\u5c0f\u65f6\u5185\u53ea\u53ef\u6210\u529f\u521b\u5efa1\u4e2a\u7fa4\u804a */
      uuid?: string
    }

    export interface CreateResponse {
      /** \u7fa4ID */
      chat_id?: string
      /** \u7fa4\u5934\u50cfURL */
      avatar?: string
      /** \u7fa4\u540d\u79f0 */
      name?: string
      /** \u7fa4\u63cf\u8ff0 */
      description?: string
      /** \u7fa4\u56fd\u9645\u5316\u540d\u79f0 */
      i18n_names?: Lark.I18nNames
      /** \u7fa4\u4e3b ID */
      owner_id?: string
      /** \u7fa4\u4e3b ID \u7c7b\u578b */
      owner_id_type?: string
      /** \u8c01\u53ef\u4ee5\u52a0\u6025 */
      urgent_setting?: 'only_owner' | 'all_members'
      /** \u8c01\u53ef\u4ee5\u53d1\u8d77\u89c6\u9891\u4f1a\u8bae */
      video_conference_setting?: 'only_owner' | 'all_members'
      /** \u52a0user/bot\u5165\u7fa4\u6743\u9650(all_members/only_owner) */
      add_member_permission?: string
      /** \u7fa4\u5206\u4eab\u6743\u9650(allowed/not_allowed) */
      share_card_permission?: string
      /** at\u6240\u6709\u4eba\u6743\u9650(all_members/only_owner) */
      at_all_permission?: string
      /** \u7fa4\u7f16\u8f91\u6743\u9650(all_members/only_owner) */
      edit_permission?: string
      /** \u7fa4\u6d88\u606f\u6a21\u5f0f */
      group_message_type?: string
      /** \u7fa4\u6a21\u5f0f */
      chat_mode?: string
      /** \u7fa4\u7c7b\u578b */
      chat_type?: string
      /** \u4f18\u5148\u7ea7\u6700\u9ad8\u7684\u4e00\u4e2a\u7fa4tag */
      chat_tag?: string
      /** \u662f\u5426\u662f\u5916\u90e8\u7fa4 */
      external?: boolean
      /** tenant key */
      tenant_key?: string
      /** \u5165\u7fa4\u6d88\u606f\u53ef\u89c1\u6027 */
      join_message_visibility?: string
      /** \u51fa\u7fa4\u6d88\u606f\u53ef\u89c1\u6027 */
      leave_message_visibility?: string
      /** \u52a0\u7fa4\u5ba1\u6279 */
      membership_approval?: string
      /** \u53d1\u8a00\u6743\u9650 */
      moderation_permission?: string
      /** \u9632\u6cc4\u5bc6\u6a21\u5f0f\u8bbe\u7f6e */
      restricted_mode_setting?: Lark.RestrictedModeSetting
      /** \u9690\u85cf\u7fa4\u6210\u5458\u4eba\u6570\u8bbe\u7f6e */
      hide_member_count_setting?: 'all_members' | 'only_owner'
    }

    export interface UpdateRequest {
      /** \u7fa4\u5934\u50cf\u5bf9\u5e94\u7684 Image Key\uff0c\u53ef\u901a\u8fc7[\u4e0a\u4f20\u56fe\u7247](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/image/create)\u83b7\u53d6\uff08\u6ce8\u610f\uff1a\u4e0a\u4f20\u56fe\u7247\u7684 ==image_type== \u9700\u8981\u6307\u5b9a\u4e3a ==avatar==\uff09 */
      avatar?: string
      /** \u7fa4\u540d\u79f0 */
      name?: string
      /** \u7fa4\u63cf\u8ff0 */
      description?: string
      /** \u7fa4\u56fd\u9645\u5316\u540d\u79f0 */
      i18n_names?: Lark.I18nNames
      /** \u52a0 user/bot \u5165\u7fa4\u6743\u9650(all_members/only_owner) */
      add_member_permission?: string
      /** \u7fa4\u5206\u4eab\u6743\u9650(allowed/not_allowed) */
      share_card_permission?: string
      /** at \u6240\u6709\u4eba\u6743\u9650(all_members/only_owner) */
      at_all_permission?: string
      /** \u7fa4\u7f16\u8f91\u6743\u9650(all_members/only_owner) */
      edit_permission?: string
      /** \u65b0\u7fa4\u4e3b ID */
      owner_id?: string
      /** \u5165\u7fa4\u6d88\u606f\u53ef\u89c1\u6027(only_owner/all_members/not_anyone) */
      join_message_visibility?: string
      /** \u51fa\u7fa4\u6d88\u606f\u53ef\u89c1\u6027(only_owner/all_members/not_anyone) */
      leave_message_visibility?: string
      /** \u52a0\u7fa4\u5ba1\u6279(no_approval_required/approval_required) */
      membership_approval?: string
      /** \u9632\u6cc4\u5bc6\u6a21\u5f0f\u8bbe\u7f6e */
      restricted_mode_setting?: Lark.RestrictedModeSetting
      /** \u7fa4\u7c7b\u578b */
      chat_type?: string
      /** \u7fa4\u6d88\u606f\u6a21\u5f0f */
      group_message_type?: 'chat' | 'thread'
      /** \u8c01\u53ef\u4ee5\u52a0\u6025 */
      urgent_setting?: 'only_owner' | 'all_members'
      /** \u8c01\u53ef\u4ee5\u53d1\u8d77\u89c6\u9891\u4f1a\u8bae */
      video_conference_setting?: 'only_owner' | 'all_members'
      /** \u9690\u85cf\u7fa4\u6210\u5458\u4eba\u6570\u8bbe\u7f6e */
      hide_member_count_setting?: 'all_members' | 'only_owner'
    }

    export interface UpdateQuery {
      /** \u6b64\u6b21\u8c03\u7528\u4e2d\u4f7f\u7528\u7684\u7528\u6237ID\u7684\u7c7b\u578b */
      user_id_type?: 'user_id' | 'union_id' | 'open_id'
    }

    export interface GetQuery {
      /** \u6b64\u6b21\u8c03\u7528\u4e2d\u4f7f\u7528\u7684\u7528\u6237ID\u7684\u7c7b\u578b */
      user_id_type?: 'user_id' | 'union_id' | 'open_id'
    }

    export interface GetResponse {
      /** \u7fa4\u5934\u50cfURL */
      avatar?: string
      /** \u7fa4\u540d\u79f0 */
      name?: string
      /** \u7fa4\u63cf\u8ff0 */
      description?: string
      /** \u7fa4\u56fd\u9645\u5316\u540d\u79f0 */
      i18n_names?: Lark.I18nNames
      /** \u52a0user/bot\u5165\u7fa4\u6743\u9650(all_members/only_owner) */
      add_member_permission?: string
      /** \u7fa4\u5206\u4eab\u6743\u9650(allowed/not_allowed) */
      share_card_permission?: string
      /** at\u6240\u6709\u4eba\u6743\u9650(all_members/only_owner) */
      at_all_permission?: string
      /** \u7fa4\u7f16\u8f91\u6743\u9650(all_members/only_owner) */
      edit_permission?: string
      /** \u7fa4\u4e3bID\u7684\u7c7b\u578b(open_id/user_id/union_id) */
      owner_id_type?: string
      /** \u7fa4\u4e3bID */
      owner_id?: string
      /** \u7528\u6237\u7ba1\u7406\u5458\u5217\u8868 */
      user_manager_id_list?: string[]
      /** \u673a\u5668\u4eba\u7ba1\u7406\u5458\u5217\u8868 */
      bot_manager_id_list?: string[]
      /** \u7fa4\u6d88\u606f\u6a21\u5f0f */
      group_message_type?: string
      /** \u7fa4\u6a21\u5f0f */
      chat_mode?: string
      /** \u7fa4\u7c7b\u578b */
      chat_type?: string
      /** \u4f18\u5148\u7ea7\u6700\u9ad8\u7684\u4e00\u4e2a\u7fa4tag */
      chat_tag?: string
      /** \u5165\u7fa4\u6d88\u606f\u53ef\u89c1\u6027 */
      join_message_visibility?: string
      /** \u51fa\u7fa4\u6d88\u606f\u53ef\u89c1\u6027 */
      leave_message_visibility?: string
      /** \u52a0\u7fa4\u5ba1\u6279 */
      membership_approval?: string
      /** \u53d1\u8a00\u6743\u9650 */
      moderation_permission?: string
      /** \u662f\u5426\u662f\u5916\u90e8\u7fa4 */
      external?: boolean
      /** tenant key */
      tenant_key?: string
      /** \u7fa4\u6210\u5458\u4eba\u6570 */
      user_count?: string
      /** \u7fa4\u673a\u5668\u4eba\u6570 */
      bot_count?: string
      /** \u9632\u6cc4\u5bc6\u6a21\u5f0f\u8bbe\u7f6e */
      restricted_mode_setting?: Lark.RestrictedModeSetting
      /** \u8c01\u53ef\u4ee5\u52a0\u6025 */
      urgent_setting?: 'only_owner' | 'all_members'
      /** \u8c01\u53ef\u4ee5\u53d1\u8d77\u89c6\u9891\u4f1a\u8bae */
      video_conference_setting?: 'only_owner' | 'all_members'
      /** \u9690\u85cf\u7fa4\u6210\u5458\u4eba\u6570\u8bbe\u7f6e */
      hide_member_count_setting?: 'all_members' | 'only_owner'
      /** \u7fa4\u72b6\u6001 */
      chat_status?: 'normal' | 'dissolved' | 'dissolved_save'
    }

    export interface ListQuery extends Pagination {
      /** \u6b64\u6b21\u8c03\u7528\u4e2d\u4f7f\u7528\u7684\u7528\u6237ID\u7684\u7c7b\u578b */
      user_id_type?: 'user_id' | 'union_id' | 'open_id'
      /** \u7fa4\u7ec4\u6392\u5e8f\u65b9\u5f0f */
      sort_type?: 'ByCreateTimeAsc' | 'ByActiveTimeDesc'
    }

    export interface SearchQuery extends Pagination {
      /** \u6b64\u6b21\u8c03\u7528\u4e2d\u4f7f\u7528\u7684\u7528\u6237ID\u7684\u7c7b\u578b */
      user_id_type?: 'user_id' | 'union_id' | 'open_id'
      /** \u5173\u952e\u8bcd\u3002\u6ce8\u610f\uff1a\u5982\u679cquery\u4e3a\u7a7a\u503c\u5c06\u8fd4\u56de\u7a7a\u7684\u7ed3\u679c */
      query?: string
    }

    export interface LinkRequest {
      /** \u7fa4\u5206\u4eab\u94fe\u63a5\u6709\u6548\u65f6\u957f\uff0c\u53ef\u9009\u503cweek\u3001year\u3001permanently\uff0c\u5206\u522b\u8868\u793a7\u5929\u30011\u5e74\u4ee5\u53ca\u6c38\u4e45\u6709\u6548 */
      validity_period?: 'week' | 'year' | 'permanently'
    }

    export interface LinkResponse {
      /** \u7fa4\u5206\u4eab\u94fe\u63a5 */
      share_link?: string
      /** \u5206\u4eab\u94fe\u63a5\u8fc7\u671f\u65f6\u95f4\u6233\uff08\u79d2\u7ea7\uff09 */
      expire_time?: string
      /** \u5206\u4eab\u94fe\u63a5\u662f\u5426\u6c38\u4e45\u6709\u6548 */
      is_permanent?: boolean
    }

    export namespace Moderation {
      export interface Methods {
        /**
         * \u66f4\u65b0\u7fa4\u53d1\u8a00\u6743\u9650
         * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/chat-moderation/update
         */
        update(chat_id: string, body: UpdateRequest, query?: UpdateQuery): Promise<void>
        /**
         * \u83b7\u53d6\u7fa4\u6210\u5458\u53d1\u8a00\u6743\u9650
         * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/chat-moderation/get
         */
        get(chat_id: string, query?: GetQuery): Promise<GetResponse>
      }

      export interface UpdateRequest {
        /** \u7fa4\u53d1\u8a00\u6a21\u5f0f\uff08all_members/only_owner/moderator_list\uff0c\u5176\u4e2d moderator_list \u8868\u793a\u90e8\u5206\u7528\u6237\u53ef\u53d1\u8a00\u7684\u6a21\u5f0f\uff09 */
        moderation_setting?: string
        /** \u9009\u62e9\u90e8\u5206\u7528\u6237\u53ef\u53d1\u8a00\u6a21\u5f0f\u65f6\uff0c\u6dfb\u52a0\u7684\u53ef\u53d1\u8a00\u7528\u6237\u5217\u8868\uff08\u81ea\u52a8\u8fc7\u6ee4\u4e0d\u5728\u7fa4\u5185\u7684\u7528\u6237\uff09 */
        moderator_added_list?: string[]
        /** \u9009\u62e9\u90e8\u5206\u7528\u6237\u53ef\u53d1\u8a00\u6a21\u5f0f\u65f6\uff0c\u79fb\u9664\u7684\u53ef\u53d1\u8a00\u7528\u6237\u5217\u8868\uff08\u81ea\u52a8\u8fc7\u6ee4\u4e0d\u5728\u7fa4\u5185\u7684\u7528\u6237\uff09 */
        moderator_removed_list?: string[]
      }

      export interface UpdateQuery {
        /** \u6b64\u6b21\u8c03\u7528\u4e2d\u4f7f\u7528\u7684\u7528\u6237ID\u7684\u7c7b\u578b */
        user_id_type?: 'user_id' | 'union_id' | 'open_id'
      }

      export interface GetQuery extends Pagination {
        /** \u6b64\u6b21\u8c03\u7528\u4e2d\u4f7f\u7528\u7684\u7528\u6237ID\u7684\u7c7b\u578b */
        user_id_type?: 'user_id' | 'union_id' | 'open_id'
      }

      export interface GetResponse {
        /** \u7fa4\u53d1\u8a00\u6a21\u5f0f */
        moderation_setting?: string
        /** \u5206\u9875\u6807\u8bb0\uff0c\u5f53 has_more \u4e3a true \u65f6\uff0c\u4f1a\u540c\u65f6\u8fd4\u56de\u65b0\u7684 page_token\uff0c\u5426\u5219\u4e0d\u8fd4\u56de page_token */
        page_token?: string
        /** \u662f\u5426\u8fd8\u6709\u66f4\u591a\u9879 */
        has_more?: boolean
        /** \u53ef\u53d1\u8a00\u7528\u6237\u5217\u8868 */
        items?: Lark.ListModerator[]
      }
    }

    export namespace TopNotice {
      export interface Methods {
        /**
         * \u66f4\u65b0\u7fa4\u7f6e\u9876
         * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/chat-top_notice/put_top_notice
         */
        putTopNotice(chat_id: string, body: PutTopNoticeRequest): Promise<void>
        /**
         * \u64a4\u9500\u7fa4\u7f6e\u9876
         * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/chat-top_notice/delete_top_notice
         */
        deleteTopNotice(chat_id: string): Promise<void>
      }

      export interface PutTopNoticeRequest {
        /** \u8981\u8fdb\u884c\u53d1\u5e03\u7684\u7fa4\u7f6e\u9876 */
        chat_top_notice: Lark.ChatTopNotice[]
      }
    }

    export namespace Managers {
      export interface Methods {
        /**
         * \u6307\u5b9a\u7fa4\u7ba1\u7406\u5458
         * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/chat-managers/add_managers
         */
        addManagers(chat_id: string, body: AddManagersRequest, query?: AddManagersQuery): Promise<AddManagersResponse>
        /**
         * \u5220\u9664\u7fa4\u7ba1\u7406\u5458
         * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/chat-managers/delete_managers
         */
        deleteManagers(chat_id: string, body: DeleteManagersRequest, query?: DeleteManagersQuery): Promise<DeleteManagersResponse>
      }

      export interface AddManagersRequest {
        /** \u8981\u589e\u52a0\u7684 manager_id */
        manager_ids?: string[]
      }

      export interface AddManagersQuery {
        /** \u7fa4\u6210\u5458 id \u7c7b\u578b open_id/user_id/union_id/app_id */
        member_id_type?: 'user_id' | 'union_id' | 'open_id' | 'app_id'
      }

      export interface AddManagersResponse {
        /** \u7fa4\u76ee\u524d\u7684\u7ba1\u7406\u5458id */
        chat_managers?: string[]
        /** \u7fa4\u76ee\u524d\u7684\u7ba1\u7406\u5458bot id */
        chat_bot_managers?: string[]
      }

      export interface DeleteManagersRequest {
        /** \u8981\u5220\u9664\u7684 manager_id */
        manager_ids?: string[]
      }

      export interface DeleteManagersQuery {
        /** \u7fa4\u6210\u5458 id \u7c7b\u578b open_id/user_id/union_id/app_id */
        member_id_type?: 'user_id' | 'union_id' | 'open_id' | 'app_id'
      }

      export interface DeleteManagersResponse {
        /** \u7fa4\u76ee\u524d\u7684\u7ba1\u7406\u5458id */
        chat_managers?: string[]
        /** \u7fa4\u76ee\u524d\u7684\u7ba1\u7406\u5458bot id */
        chat_bot_managers?: string[]
      }
    }

    export namespace Members {
      export interface Methods {
        /**
         * \u5c06\u7528\u6237\u6216\u673a\u5668\u4eba\u62c9\u5165\u7fa4\u804a
         * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/chat-members/create
         */
        create(chat_id: string, body: CreateRequest, query?: CreateQuery): Promise<CreateResponse>
        /**
         * \u7528\u6237\u6216\u673a\u5668\u4eba\u4e3b\u52a8\u52a0\u5165\u7fa4\u804a
         * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/chat-members/me_join
         */
        meJoin(chat_id: string): Promise<void>
        /**
         * \u5c06\u7528\u6237\u6216\u673a\u5668\u4eba\u79fb\u51fa\u7fa4\u804a
         * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/chat-members/delete
         */
        delete(chat_id: string, body: DeleteRequest, query?: DeleteQuery): Promise<DeleteResponse>
        /**
         * \u83b7\u53d6\u7fa4\u6210\u5458\u5217\u8868
         * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/chat-members/get
         */
        get(chat_id: string, query?: GetQuery): Promise<GetResponse>
        /**
         * \u5224\u65ad\u7528\u6237\u6216\u673a\u5668\u4eba\u662f\u5426\u5728\u7fa4\u91cc
         * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/chat-members/is_in_chat
         */
        isInChat(chat_id: string): Promise<IsInChatResponse>
      }

      export interface CreateRequest {
        /**
         * \u6210\u5458\u5217\u8868
         * <b>\u6ce8\u610f\uff1a</b>\u6bcf\u6b21\u8bf7\u6c42\uff0c\u6700\u591a\u62c950\u4e2a\u7528\u6237\u6216\u80055\u4e2a\u673a\u5668\u4eba\uff0c\u5e76\u4e14\u7fa4\u7ec4\u6700\u591a\u5bb9\u7eb315\u4e2a\u673a\u5668\u4eba
         */
        id_list?: string[]
      }

      export interface CreateQuery {
        /**
         * \u8fdb\u7fa4\u6210\u5458 id \u7c7b\u578b open_id/user_id/union_id/app_id
         * <b>\u6ce8\u610f\uff1a</b>\u62c9\u673a\u5668\u4eba\u5165\u7fa4\u8bf7\u4f7f\u7528 ==app_id==
         */
        member_id_type?: 'user_id' | 'union_id' | 'open_id' | 'app_id'
        /** \u51fa\u73b0\u4e0d\u53ef\u7528ID\u540e\u7684\u5904\u7406\u65b9\u5f0f 0/1/2 */
        succeed_type?: 0 | 1 | 2
      }

      export interface CreateResponse {
        /** ID\u65e0\u6548\u7684\u6210\u5458\u5217\u8868 */
        invalid_id_list?: string[]
        /** ID\u4e0d\u5b58\u5728\u7684\u6210\u5458\u5217\u8868 */
        not_existed_id_list?: string[]
        /** \u7b49\u5f85\u7fa4\u4e3b\u6216\u7ba1\u7406\u5458\u5ba1\u6279\u7684\u6210\u5458ID\u5217\u8868 */
        pending_approval_id_list?: string[]
      }

      export interface DeleteRequest {
        /** \u6210\u5458\u5217\u8868 */
        id_list?: string[]
      }

      export interface DeleteQuery {
        /** \u51fa\u7fa4\u6210\u5458 id \u7c7b\u578b open_id/user_id/union_id/app_id */
        member_id_type?: 'user_id' | 'union_id' | 'open_id' | 'app_id'
      }

      export interface DeleteResponse {
        /** \u65e0\u6548\u6210\u5458\u5217\u8868 */
        invalid_id_list?: string[]
      }

      export interface GetQuery extends Pagination {
        /** \u7fa4\u6210\u5458 \u7528\u6237 ID \u7c7b\u578b\uff0c\u8be6\u60c5\u53c2\u89c1 [\u7528\u6237\u76f8\u5173\u7684 ID \u6982\u5ff5](https://open.feishu.cn/document/home/user-identity-introduction/introduction) */
        member_id_type?: 'user_id' | 'union_id' | 'open_id'
      }

      export interface GetResponse {
        /** member\u5217\u8868 */
        items?: Lark.ListMember[]
        /** \u5206\u9875\u6807\u8bb0\uff0c\u5f53 has_more \u4e3a true \u65f6\uff0c\u4f1a\u540c\u65f6\u8fd4\u56de\u65b0\u7684 page_token\uff0c\u5426\u5219\u4e0d\u8fd4\u56de page_token */
        page_token?: string
        /** \u662f\u5426\u8fd8\u6709\u66f4\u591a\u9879 */
        has_more?: boolean
        /** \u6210\u5458\u603b\u6570 */
        member_total?: number
      }

      export interface IsInChatResponse {
        /** \u7528\u6237\u6216\u8005\u673a\u5668\u4eba\u662f\u5426\u5728\u7fa4\u4e2d */
        is_in_chat?: boolean
      }
    }

    export namespace Announcement {
      export interface Methods {
        /**
         * \u66f4\u65b0\u7fa4\u516c\u544a\u4fe1\u606f
         * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/chat-announcement/patch
         */
        patch(chat_id: string, body: PatchRequest): Promise<void>
        /**
         * \u83b7\u53d6\u7fa4\u516c\u544a\u4fe1\u606f
         * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/chat-announcement/get
         */
        get(chat_id: string, query?: GetQuery): Promise<GetResponse>
      }

      export interface PatchRequest {
        /** \u6587\u6863\u5f53\u524d\u7248\u672c\u53f7 int64 \u7c7b\u578b\uff0cget \u63a5\u53e3\u4f1a\u8fd4\u56de */
        revision: string
        /**
         * \u4fee\u6539\u6587\u6863\u8bf7\u6c42\u7684\u5e8f\u5217\u5316\u5b57\u6bb5
         * \u66f4\u65b0\u516c\u544a\u4fe1\u606f\u7684\u683c\u5f0f\u548c\u66f4\u65b0[\u4e91\u6587\u6863](https://open.feishu.cn/document/ukTMukTMukTM/uYDM2YjL2AjN24iNwYjN)\u683c\u5f0f\u76f8\u540c
         */
        requests?: string[]
      }

      export interface GetQuery {
        /** \u6b64\u6b21\u8c03\u7528\u4e2d\u4f7f\u7528\u7684\u7528\u6237ID\u7684\u7c7b\u578b */
        user_id_type?: 'user_id' | 'union_id' | 'open_id'
      }

      export interface GetResponse {
        /** CCM \u6587\u6863\u5e8f\u5217\u5316\u4fe1\u606f */
        content?: string
        /** \u6587\u6863\u5f53\u524d\u7248\u672c\u53f7 \u7eaf\u6570\u5b57 */
        revision?: string
        /** \u6587\u6863\u751f\u6210\u7684\u65f6\u95f4\u6233\uff08\u79d2\uff09 */
        create_time?: string
        /** \u6d88\u606f\u66f4\u65b0\u7684\u65f6\u95f4\u6233\uff08\u79d2\uff09 */
        update_time?: string
        /** \u6587\u6863\u6240\u6709\u8005id\u7c7b\u578b\uff0c open_id/user_id/union_id/app_id */
        owner_id_type?: 'user_id' | 'union_id' | 'open_id' | 'app_id'
        /** \u6587\u6863\u6240\u6709\u8005id */
        owner_id?: string
        /** \u6587\u6863\u6700\u65b0\u4fee\u6539\u8005id\u7c7b\u578b\uff0c open_id/user_id/union_id/app_id */
        modifier_id_type?: 'user_id' | 'union_id' | 'open_id' | 'app_id'
        /** \u6587\u6863\u6700\u65b0\u4fee\u6539\u8005id */
        modifier_id?: string
      }
    }

    export namespace Tab {
      export interface Methods {
        /**
         * \u6dfb\u52a0\u4f1a\u8bdd\u6807\u7b7e\u9875
         * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/chat-tab/create
         */
        create(chat_id: string, body: CreateRequest): Promise<CreateResponse>
        /**
         * \u5220\u9664\u4f1a\u8bdd\u6807\u7b7e\u9875
         * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/chat-tab/delete_tabs
         */
        deleteTabs(chat_id: string, body: DeleteTabsRequest): Promise<DeleteTabsResponse>
        /**
         * \u66f4\u65b0\u4f1a\u8bdd\u6807\u7b7e\u9875
         * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/chat-tab/update_tabs
         */
        updateTabs(chat_id: string, body: UpdateTabsRequest): Promise<UpdateTabsResponse>
        /**
         * \u4f1a\u8bdd\u6807\u7b7e\u9875\u6392\u5e8f
         * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/chat-tab/sort_tabs
         */
        sortTabs(chat_id: string, body: SortTabsRequest): Promise<SortTabsResponse>
        /**
         * \u62c9\u53d6\u4f1a\u8bdd\u6807\u7b7e\u9875
         * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/chat-tab/list_tabs
         */
        listTabs(chat_id: string): Promise<ListTabsResponse>
      }

      export interface CreateRequest {
        /** \u4f1a\u8bdd\u6807\u7b7e\u9875 */
        chat_tabs: Lark.ChatTab[]
      }

      export interface CreateResponse {
        /** \u7fa4\u6807\u7b7e\u5217\u8868 */
        chat_tabs?: Lark.ChatTab[]
      }

      export interface DeleteTabsRequest {
        /** \u4f1a\u8bdd\u6807\u7b7e\u9875id\u5217\u8868 */
        tab_ids: string[]
      }

      export interface DeleteTabsResponse {
        /** \u7fa4\u6807\u7b7e\u5217\u8868 */
        chat_tabs?: Lark.ChatTab[]
      }

      export interface UpdateTabsRequest {
        /** \u4f1a\u8bdd\u6807\u7b7e\u9875 */
        chat_tabs?: Lark.ChatTab[]
      }

      export interface UpdateTabsResponse {
        /** \u7fa4\u6807\u7b7e\u5217\u8868 */
        chat_tabs?: Lark.ChatTab[]
      }

      export interface SortTabsRequest {
        /** \u4f1a\u8bdd\u6807\u7b7e\u9875ID\u5217\u8868 */
        tab_ids?: string[]
      }

      export interface SortTabsResponse {
        /** \u7fa4\u6807\u7b7e\u5217\u8868 */
        chat_tabs?: Lark.ChatTab[]
      }

      export interface ListTabsResponse {
        /** \u4f1a\u8bdd\u6807\u7b7e\u9875 */
        chat_tabs?: Lark.ChatTab[]
      }
    }

    export namespace MenuTree {
      export interface Methods {
        /**
         * \u6dfb\u52a0\u7fa4\u83dc\u5355
         * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/chat-menu_tree/create
         */
        create(chat_id: string, body: CreateRequest): Promise<CreateResponse>
        /**
         * \u5220\u9664\u7fa4\u83dc\u5355
         * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/chat-menu_tree/delete
         */
        delete(chat_id: string, body: DeleteRequest): Promise<DeleteResponse>
        /**
         * \u6392\u5e8f\u7fa4\u83dc\u5355
         * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/chat-menu_tree/sort
         */
        sort(chat_id: string, body: SortRequest): Promise<SortResponse>
        /**
         * \u83b7\u53d6\u7fa4\u83dc\u5355
         * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/chat-menu_tree/get
         */
        get(chat_id: string): Promise<GetResponse>
      }

      export interface CreateRequest {
        /** \u8981\u5411\u7fa4\u5185\u8ffd\u52a0\u7684\u83dc\u5355 */
        menu_tree: Lark.ChatMenuTree
      }

      export interface CreateResponse {
        /** \u8ffd\u52a0\u540e\u7fa4\u5185\u73b0\u6709\u83dc\u5355 */
        menu_tree?: Lark.ChatMenuTree
      }

      export interface DeleteRequest {
        /** \u8981\u5220\u9664\u7684\u4e00\u7ea7\u83dc\u5355ID\u5217\u8868 */
        chat_menu_top_level_ids: string[]
      }

      export interface DeleteResponse {
        /** \u7fa4\u5185\u73b0\u6709\u83dc\u5355 */
        menu_tree?: Lark.ChatMenuTree
      }

      export interface SortRequest {
        /** \u4e00\u7ea7\u83dc\u5355id\u5217\u8868 */
        chat_menu_top_level_ids: string[]
      }

      export interface SortResponse {
        /** \u6392\u5e8f\u540e\u7fa4\u5185\u83dc\u5355 */
        menu_tree?: Lark.ChatMenuTree
      }

      export interface GetResponse {
        /** \u7fa4\u5185\u6240\u6709\u83dc\u5355 */
        menu_tree?: Lark.ChatMenuTree
      }
    }

    export namespace MenuItem {
      export interface Methods {
        /**
         * \u4fee\u6539\u7fa4\u83dc\u5355\u5143\u4fe1\u606f
         * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/chat-menu_item/patch
         */
        patch(chat_id: string, menu_item_id: string, body: PatchRequest): Promise<PatchResponse>
      }

      export interface PatchRequest {
        /** \u4fee\u6539\u7684\u5b57\u6bb5 */
        update_fields: ('ICON' | 'NAME' | 'I18N_NAME' | 'REDIRECT_LINK')[]
        /** \u5143\u4fe1\u606f */
        chat_menu_item: Lark.ChatMenuItem
      }

      export interface PatchResponse {
        chat_menu_item?: Lark.ChatMenuItem
      }
    }
  }

  export namespace AppFeedCard {
    export interface Methods {
      batch: Batch.Methods
      /**
       * \u521b\u5efa\u5e94\u7528\u6d88\u606f\u6d41\u5361\u7247
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/group/im-v2/app_feed_card/create
       */
      create(body: CreateRequest, query?: CreateQuery): Promise<CreateResponse>
    }

    export interface CreateRequest {
      /** \u5e94\u7528\u6d88\u606f\u5361\u7247 */
      app_feed_card?: Lark.OpenAppFeedCard
      /** \u7528\u6237 ID */
      user_ids?: string[]
    }

    export interface CreateQuery {
      /** \u7528\u6237 ID \u7c7b\u578b */
      user_id_type?: 'open_id' | 'union_id' | 'user_id'
    }

    export interface CreateResponse {
      /** \u5931\u8d25\u7684\u5361\u7247 */
      failed_cards?: Lark.OpenFailedUserAppFeedCardItem[]
      /** \u5361\u7247\u4e1a\u52a1 ID */
      biz_id?: string
    }

    export namespace Batch {
      export interface Methods {
        /**
         * \u66f4\u65b0\u5e94\u7528\u6d88\u606f\u6d41\u5361\u7247
         * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/group/im-v2/app_feed_card-batch/update
         */
        update(body: UpdateRequest, query?: UpdateQuery): Promise<UpdateResponse>
        /**
         * \u5220\u9664\u5e94\u7528\u6d88\u606f\u6d41\u5361\u7247
         * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/group/im-v2/app_feed_card-batch/delete
         */
        delete(body: DeleteRequest, query?: DeleteQuery): Promise<DeleteResponse>
      }

      export interface UpdateRequest {
        /** \u5e94\u7528\u6d88\u606f\u5361\u7247 */
        feed_cards?: Lark.UserOpenAppFeedCardUpdater[]
      }

      export interface UpdateQuery {
        /** \u6b64\u6b21\u8c03\u7528\u4e2d\u4f7f\u7528\u7684\u7528\u6237ID\u7684\u7c7b\u578b \u53ef\u9009\u503c\u6709:     - open_id: \u4ee5open_id\u6765\u8bc6\u522b\u7528\u6237     - user_id: \u4ee5user_id\u6765\u8bc6\u522b\u7528\u6237     - union_id: \u4ee5union_id\u6765\u8bc6\u522b\u7528\u6237 */
        user_id_type?: 'open_id' | 'user_id' | 'union_id'
      }

      export interface UpdateResponse {
        /** \u5931\u8d25\u7684\u5361\u7247 */
        failed_cards?: Lark.OpenFailedUserAppFeedCardItem[]
      }

      export interface DeleteRequest {
        /** \u5e94\u7528\u6d88\u606f\u5361\u7247 */
        feed_cards?: Lark.UserOpenAppFeedCardDeleter[]
      }

      export interface DeleteQuery {
        /** \u6b64\u6b21\u8c03\u7528\u4e2d\u4f7f\u7528\u7684\u7528\u6237ID\u7684\u7c7b\u578b \u53ef\u9009\u503c\u6709:     - open_id: \u4ee5open_id\u6765\u8bc6\u522b\u7528\u6237     - user_id: \u4ee5user_id\u6765\u8bc6\u522b\u7528\u6237     - union_id: \u4ee5union_id\u6765\u8bc6\u522b\u7528\u6237 */
        user_id_type?: 'open_id' | 'user_id' | 'union_id'
      }

      export interface DeleteResponse {
        /** \u5931\u8d25\u7684\u5361\u7247 */
        failed_cards?: Lark.OpenFailedUserAppFeedCardItem[]
      }
    }
  }

  export namespace FeedCard {
    export interface Methods {
      /**
       * \u673a\u5668\u4eba\u5355\u804a\u5373\u65f6\u63d0\u9192
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/group/im-v2/feed_card/bot_time_sentive
       */
      botTimeSentive(body: BotTimeSentiveRequest, query?: BotTimeSentiveQuery): Promise<BotTimeSentiveResponse>
      /**
       * \u5373\u65f6\u63d0\u9192
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/group/im-v2/feed_card/patch
       */
      patch(feed_card_id: string, body: PatchRequest, query?: PatchQuery): Promise<PatchResponse>
    }

    export interface BotTimeSentiveRequest {
      /** \u4e34\u65f6\u7f6e\u9876\u72b6\u6001\uff0ctrue-\u6253\u5f00\uff0cfalse-\u5173\u95ed */
      time_sensitive: boolean
      /** \u7528\u6237id \u5217\u8868 */
      user_ids: string[]
    }

    export interface BotTimeSentiveQuery {
      /** \u6b64\u6b21\u8c03\u7528\u4e2d\u4f7f\u7528\u7684\u7528\u6237ID\u7684\u7c7b\u578b \u53ef\u9009\u503c\u6709:     - open_id: \u4ee5open_id\u6765\u8bc6\u522b\u7528\u6237     - user_id: \u4ee5user_id\u6765\u8bc6\u522b\u7528\u6237     - union_id: \u4ee5union_id\u6765\u8bc6\u522b\u7528\u6237 */
      user_id_type: 'open_id' | 'user_id' | 'union_id'
    }

    export interface BotTimeSentiveResponse {
      /** \u5931\u8d25\u539f\u56e0 */
      failed_user_reasons?: Lark.FailedReason[]
    }

    export interface PatchRequest {
      /** \u4e34\u65f6\u7f6e\u9876\u72b6\u6001\uff0ctrue-\u6253\u5f00\uff0cfalse-\u5173\u95ed */
      time_sensitive: boolean
      /** \u7528\u6237id \u5217\u8868 */
      user_ids: string[]
    }

    export interface PatchQuery {
      /** \u6b64\u6b21\u8c03\u7528\u4e2d\u4f7f\u7528\u7684\u7528\u6237ID\u7684\u7c7b\u578b \u53ef\u9009\u503c\u6709:     - open_id: \u4ee5open_id\u6765\u8bc6\u522b\u7528\u6237     - user_id: \u4ee5user_id\u6765\u8bc6\u522b\u7528\u6237     - union_id: \u4ee5union_id\u6765\u8bc6\u522b\u7528\u6237 */
      user_id_type: 'open_id' | 'user_id' | 'union_id'
    }

    export interface PatchResponse {
      /** \u5931\u8d25\u539f\u56e0 */
      failed_user_reasons?: Lark.FailedReason[]
    }
  }

  export namespace ChatButton {
    export interface Methods {
      /**
       * \u66f4\u65b0\u6d88\u606f\u6d41\u5361\u7247\u6309\u94ae
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/group/im-v2/chat_button/update
       */
      update(body: UpdateRequest, query?: UpdateQuery): Promise<UpdateResponse>
    }

    export interface UpdateRequest {
      /** \u7528\u6237 ID \u5217\u8868 */
      user_ids?: string[]
      /** \u7fa4 ID */
      chat_id: string
      /** \u6309\u94ae */
      buttons?: Lark.OpenAppFeedCardButtons
    }

    export interface UpdateQuery {
      /** \u7528\u6237 ID \u7c7b\u578b */
      user_id_type?: 'open_id' | 'union_id' | 'user_id'
    }

    export interface UpdateResponse {
      /** \u5931\u8d25\u7684\u7528\u6237 */
      failed_user_reasons?: Lark.FailedReason[]
    }
  }

  export namespace BizEntityTagRelation {
    export interface Methods {
      /**
       * \u67e5\u8be2\u5b9e\u4f53\u4e0e\u6807\u7b7e\u7684\u7ed1\u5b9a\u5173\u7cfb
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/group/im-v2/biz_entity_tag_relation/get
       */
      get(query?: GetQuery): Promise<GetResponse>
      /**
       * \u7ed1\u5b9a\u6807\u7b7e\u5230\u7fa4
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/group/im-v2/biz_entity_tag_relation/create
       */
      create(body: CreateRequest): Promise<void>
      /**
       * \u89e3\u7ed1\u6807\u7b7e\u4e0e\u7fa4
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/group/im-v2/biz_entity_tag_relation/update
       */
      update(body: UpdateRequest): Promise<void>
    }

    export interface GetQuery {
      /** \u4e1a\u52a1\u7c7b\u578b */
      tag_biz_type: 'chat'
      /** \u4e1a\u52a1\u5b9e\u4f53id */
      biz_entity_id: string
    }

    export interface GetResponse {
      /** \u6807\u7b7e\u5185\u5bb9\u53ca\u7ed1\u5b9a\u65f6\u95f4 */
      tag_info_with_bind_versions?: Lark.TagInfoWithBindVersion[]
    }

    export interface CreateRequest {
      /** \u4e1a\u52a1\u7c7b\u578b */
      tag_biz_type: 'chat'
      /** \u4e1a\u52a1\u5b9e\u4f53id */
      biz_entity_id: string
      /** \u6807\u7b7eid */
      tag_ids?: string[]
    }

    export interface UpdateRequest {
      /** \u4e1a\u52a1\u7c7b\u578b */
      tag_biz_type: 'chat'
      /** \u4e1a\u52a1\u5b9e\u4f53id */
      biz_entity_id: string
      /** \u6807\u7b7eid */
      tag_ids?: string[]
    }
  }

  export namespace Tag {
    export interface Methods {
      /**
       * \u521b\u5efa\u6807\u7b7e
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/group/im-v2/tag/create
       */
      create(body: CreateRequest): Promise<CreateResponse>
      /**
       * \u4fee\u6539\u6807\u7b7e
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/group/im-v2/tag/patch
       */
      patch(tag_id: string, body: PatchRequest): Promise<PatchResponse>
    }

    export interface CreateRequest {
      /** \u521b\u5efa\u6807\u7b7e */
      create_tag: Lark.CreateTag
    }

    export interface CreateResponse {
      /** \u521b\u5efa\u7684tagid */
      id?: string
      /** \u521b\u5efa\u5931\u8d25\u539f\u56e0 */
      create_tag_fail_reason?: Lark.CreateTagFailReason
    }

    export interface PatchRequest {
      /** \u7f16\u8f91\u6807\u7b7e */
      patch_tag?: Lark.PatchTag
    }

    export interface PatchResponse {
      /** \u7f16\u8f91\u540e\u7684taginfo */
      tag_info?: Lark.TagInfo
      /** \u4fee\u6539\u5931\u8d25\u539f\u56e0 */
      patch_tag_fail_reason?: Lark.PatchTagFailReason
    }
  }
}

Internal.define({
  '/im/v1/messages': {
    POST: 'im.message.create',
    GET: { name: 'im.message.list', pagination: { argIndex: 0 } },
  },
  '/im/v1/messages/{message_id}/reply': {
    POST: 'im.message.reply',
  },
  '/im/v1/messages/{message_id}': {
    PUT: 'im.message.update',
    DELETE: 'im.message.delete',
    GET: 'im.message.get',
    PATCH: 'im.message.patch',
  },
  '/im/v1/messages/{message_id}/forward': {
    POST: 'im.message.forward',
  },
  '/im/v1/messages/merge_forward': {
    POST: 'im.message.mergeForward',
  },
  '/im/v1/threads/{thread_id}/forward': {
    POST: 'im.thread.forward',
  },
  '/im/v1/messages/{message_id}/push_follow_up': {
    POST: 'im.message.pushFollowUp',
  },
  '/im/v1/messages/{message_id}/read_users': {
    GET: { name: 'im.message.readUsers', pagination: { argIndex: 1 } },
  },
  '/im/v1/messages/{message_id}/resources/{file_key}': {
    GET: { name: 'im.message.resource.get', type: 'binary' },
  },
  '/im/v1/batch_messages/{batch_message_id}': {
    DELETE: 'im.batchMessage.delete',
  },
  '/im/v1/batch_messages/{batch_message_id}/read_user': {
    GET: 'im.batchMessage.readUser',
  },
  '/im/v1/batch_messages/{batch_message_id}/get_progress': {
    GET: 'im.batchMessage.getProgress',
  },
  '/im/v1/images': {
    POST: { name: 'im.image.create', multipart: true },
  },
  '/im/v1/images/{image_key}': {
    GET: { name: 'im.image.get', type: 'binary' },
  },
  '/im/v1/files': {
    POST: { name: 'im.file.create', multipart: true },
  },
  '/im/v1/files/{file_key}': {
    GET: { name: 'im.file.get', type: 'binary' },
  },
  '/im/v1/messages/{message_id}/urgent_app': {
    PATCH: 'im.message.urgentApp',
  },
  '/im/v1/messages/{message_id}/urgent_sms': {
    PATCH: 'im.message.urgentSms',
  },
  '/im/v1/messages/{message_id}/urgent_phone': {
    PATCH: 'im.message.urgentPhone',
  },
  '/im/v1/messages/{message_id}/reactions': {
    POST: 'im.message.reaction.create',
    GET: { name: 'im.message.reaction.list', pagination: { argIndex: 1 } },
  },
  '/im/v1/messages/{message_id}/reactions/{reaction_id}': {
    DELETE: 'im.message.reaction.delete',
  },
  '/im/v1/pins': {
    POST: 'im.pin.create',
    GET: { name: 'im.pin.list', pagination: { argIndex: 0 } },
  },
  '/im/v1/pins/{message_id}': {
    DELETE: 'im.pin.delete',
  },
  '/im/v2/url_previews/batch_update': {
    POST: 'im.urlPreview.batchUpdate',
  },
  '/im/v1/chats': {
    POST: 'im.chat.create',
    GET: { name: 'im.chat.list', pagination: { argIndex: 0 } },
  },
  '/im/v1/chats/{chat_id}': {
    DELETE: 'im.chat.delete',
    PUT: 'im.chat.update',
    GET: 'im.chat.get',
  },
  '/im/v1/chats/{chat_id}/moderation': {
    PUT: 'im.chat.moderation.update',
    GET: 'im.chat.moderation.get',
  },
  '/im/v1/chats/{chat_id}/top_notice/put_top_notice': {
    POST: 'im.chat.topNotice.putTopNotice',
  },
  '/im/v1/chats/{chat_id}/top_notice/delete_top_notice': {
    POST: 'im.chat.topNotice.deleteTopNotice',
  },
  '/im/v1/chats/search': {
    GET: { name: 'im.chat.search', pagination: { argIndex: 0 } },
  },
  '/im/v1/chats/{chat_id}/link': {
    POST: 'im.chat.link',
  },
  '/im/v1/chats/{chat_id}/managers/add_managers': {
    POST: 'im.chat.managers.addManagers',
  },
  '/im/v1/chats/{chat_id}/managers/delete_managers': {
    POST: 'im.chat.managers.deleteManagers',
  },
  '/im/v1/chats/{chat_id}/members': {
    POST: 'im.chat.members.create',
    DELETE: 'im.chat.members.delete',
    GET: 'im.chat.members.get',
  },
  '/im/v1/chats/{chat_id}/members/me_join': {
    PATCH: 'im.chat.members.meJoin',
  },
  '/im/v1/chats/{chat_id}/members/is_in_chat': {
    GET: 'im.chat.members.isInChat',
  },
  '/im/v1/chats/{chat_id}/announcement': {
    PATCH: 'im.chat.announcement.patch',
    GET: 'im.chat.announcement.get',
  },
  '/im/v1/chats/{chat_id}/chat_tabs': {
    POST: 'im.chat.tab.create',
  },
  '/im/v1/chats/{chat_id}/chat_tabs/delete_tabs': {
    DELETE: 'im.chat.tab.deleteTabs',
  },
  '/im/v1/chats/{chat_id}/chat_tabs/update_tabs': {
    POST: 'im.chat.tab.updateTabs',
  },
  '/im/v1/chats/{chat_id}/chat_tabs/sort_tabs': {
    POST: 'im.chat.tab.sortTabs',
  },
  '/im/v1/chats/{chat_id}/chat_tabs/list_tabs': {
    GET: 'im.chat.tab.listTabs',
  },
  '/im/v1/chats/{chat_id}/menu_tree': {
    POST: 'im.chat.menuTree.create',
    DELETE: 'im.chat.menuTree.delete',
    GET: 'im.chat.menuTree.get',
  },
  '/im/v1/chats/{chat_id}/menu_items/{menu_item_id}': {
    PATCH: 'im.chat.menuItem.patch',
  },
  '/im/v1/chats/{chat_id}/menu_tree/sort': {
    POST: 'im.chat.menuTree.sort',
  },
  '/im/v2/app_feed_card': {
    POST: 'im.appFeedCard.create',
  },
  '/im/v2/app_feed_card/batch': {
    PUT: 'im.appFeedCard.batch.update',
    DELETE: 'im.appFeedCard.batch.delete',
  },
  '/im/v2/feed_cards/bot_time_sentive': {
    PATCH: 'im.feedCard.botTimeSentive',
  },
  '/im/v2/chat_button': {
    PUT: 'im.chatButton.update',
  },
  '/im/v2/feed_cards/{feed_card_id}': {
    PATCH: 'im.feedCard.patch',
  },
  '/im/v2/biz_entity_tag_relation': {
    GET: 'im.bizEntityTagRelation.get',
    POST: 'im.bizEntityTagRelation.create',
    PUT: 'im.bizEntityTagRelation.update',
  },
  '/im/v2/tags': {
    POST: 'im.tag.create',
  },
  '/im/v2/tags/{tag_id}': {
    PATCH: 'im.tag.patch',
  },
})
