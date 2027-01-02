/** Retained Feishu OpenAPI declarations from satori@662c3daff128b4b610ebbc393bac388679e60010. */
import type * as Lark from './index.ts'
import { Internal, type Paginated, type Pagination } from '../internal.ts'

declare module '../internal.ts' {
  interface Internal {
    contact: Contact.Methods
  }
}

export namespace Contact {
  export interface Methods {
    scope: Scope.Methods
    user: User.Methods
    group: Group.Methods
    customAttr: CustomAttr.Methods
    employeeTypeEnum: EmployeeTypeEnum.Methods
    department: Department.Methods
    unit: Unit.Methods
    functionalRole: FunctionalRole.Methods
    jobLevel: JobLevel.Methods
    jobFamily: JobFamily.Methods
    jobTitle: JobTitle.Methods
    workCity: WorkCity.Methods
  }

  export namespace Scope {
    export interface Methods {
      /**
       * \u83b7\u53d6\u901a\u8baf\u5f55\u6388\u6743\u8303\u56f4
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/scope/list
       */
      list(query?: ListQuery): Promise<ListResponse>
    }

    export interface ListQuery extends Pagination {
      /** \u8fd4\u56de\u503c\u7684\u7528\u6237ID\u7684\u7c7b\u578b */
      user_id_type?: 'open_id' | 'union_id' | 'user_id'
      /** \u8fd4\u56de\u503c\u7684\u90e8\u95e8ID\u7684\u7c7b\u578b */
      department_id_type?: 'department_id' | 'open_department_id'
    }

    export interface ListResponse {
      /** \u5df2\u6388\u6743\u90e8\u95e8\u5217\u8868\uff0c\u6388\u6743\u8303\u56f4\u4e3a\u5168\u5458\u53ef\u89c1\u65f6\u8fd4\u56de\u7684\u662f\u5f53\u524d\u4f01\u4e1a\u7684\u6240\u6709\u4e00\u7ea7\u90e8\u95e8\u5217\u8868 */
      department_ids?: string[]
      /** \u5df2\u6388\u6743\u7528\u6237\u5217\u8868\uff0c\u5e94\u7528\u7533\u8bf7\u4e86\u83b7\u53d6\u7528\u6237user_id \u6743\u9650\u65f6\u8fd4\u56de\uff1b\u5f53\u6388\u6743\u8303\u56f4\u4e3a\u5168\u5458\u53ef\u89c1\u65f6\u8fd4\u56de\u7684\u662f\u5f53\u524d\u4f01\u4e1a\u6240\u6709\u9876\u7ea7\u90e8\u95e8\u7528\u6237\u5217\u8868 */
      user_ids?: string[]
      /** \u5df2\u6388\u6743\u7684\u7528\u6237\u7ec4\uff0c\u6388\u6743\u8303\u56f4\u4e3a\u5168\u5458\u53ef\u89c1\u65f6\u8fd4\u56de\u7684\u662f\u5f53\u524d\u4f01\u4e1a\u6240\u6709\u7528\u6237\u7ec4 */
      group_ids?: string[]
      /** \u662f\u5426\u8fd8\u6709\u66f4\u591a\u9879 */
      has_more?: boolean
      /** \u5206\u9875\u6807\u8bb0\uff0c\u5f53 has_more \u4e3a true \u65f6\uff0c\u4f1a\u540c\u65f6\u8fd4\u56de\u65b0\u7684 page_token */
      page_token?: string
    }
  }

  export namespace User {
    export interface Methods {
      /**
       * \u521b\u5efa\u7528\u6237
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/user/create
       */
      create(body: CreateRequest, query?: CreateQuery): Promise<CreateResponse>
      /**
       * \u4fee\u6539\u7528\u6237\u90e8\u5206\u4fe1\u606f
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/user/patch
       */
      patch(user_id: string, body: PatchRequest, query?: PatchQuery): Promise<PatchResponse>
      /**
       * \u66f4\u65b0\u7528\u6237 ID
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/user/update_user_id
       */
      updateUserId(user_id: string, body: UpdateUserIdRequest, query?: UpdateUserIdQuery): Promise<void>
      /**
       * \u83b7\u53d6\u5355\u4e2a\u7528\u6237\u4fe1\u606f
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/user/get
       */
      get(user_id: string, query?: GetQuery): Promise<GetResponse>
      /**
       * \u6279\u91cf\u83b7\u53d6\u7528\u6237\u4fe1\u606f
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/user/batch
       */
      batch(query?: BatchQuery): Promise<BatchResponse>
      /**
       * \u83b7\u53d6\u90e8\u95e8\u76f4\u5c5e\u7528\u6237\u5217\u8868
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/user/find_by_department
       */
      findByDepartment(query?: FindByDepartmentQuery): Paginated<Lark.User>
      /**
       * \u901a\u8fc7\u624b\u673a\u53f7\u6216\u90ae\u7bb1\u83b7\u53d6\u7528\u6237 ID
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/user/batch_get_id
       */
      batchGetId(body: BatchGetIdRequest, query?: BatchGetIdQuery): Promise<BatchGetIdResponse>
      /**
       * \u5220\u9664\u7528\u6237
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/user/delete
       */
      delete(user_id: string, body: DeleteRequest, query?: DeleteQuery): Promise<void>
      /**
       * \u6062\u590d\u5df2\u5220\u9664\u7528\u6237
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/user/resurrect
       */
      resurrect(user_id: string, body: ResurrectRequest, query?: ResurrectQuery): Promise<void>
      /**
       * \u83b7\u53d6\u7528\u6237\u5217\u8868
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/user/list
       */
      list(query?: ListQuery): Paginated<Lark.User>
      /**
       * \u66f4\u65b0\u7528\u6237\u6240\u6709\u4fe1\u606f
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/user/update
       */
      update(user_id: string, body: UpdateRequest, query?: UpdateQuery): Promise<UpdateResponse>
    }

    export const enum CreateRequestGender {
      /** \u4fdd\u5bc6 */
      Unkown = 0,
      /** \u7537 */
      Male = 1,
      /** \u5973 */
      Female = 2,
      /** \u5176\u4ed6 */
      Others = 3,
    }

    export interface CreateRequest {
      /** \u79df\u6237\u5185\u7528\u6237\u7684\u552f\u4e00\u6807\u8bc6 */
      user_id?: string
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
      gender?: CreateRequestGender
      /** \u5934\u50cf\u7684\u6587\u4ef6Key */
      avatar_key?: string
      /** \u7528\u6237\u6240\u5728\u7684\u90e8\u95e8 */
      department_ids: string[]
      /** \u7528\u6237\u7684\u4e0a\u7ea7\u9886\u5bfc */
      leader_user_id?: string
      /** \u57ce\u5e02 */
      city?: string
      /** \u56fd\u5bb6 */
      country?: string
      /** \u5de5\u4f4d */
      work_station?: string
      /** \u5165\u804c\u65f6\u95f4 */
      join_time?: number
      /** \u5de5\u53f7 */
      employee_no?: string
      /** \u5458\u5de5\u7c7b\u578b */
      employee_type: number
      /** \u7528\u6237\u6392\u5e8f\u4fe1\u606f */
      orders?: Lark.UserOrder[]
      /** \u81ea\u5b9a\u4e49\u5c5e\u6027 */
      custom_attrs?: Lark.UserCustomAttr[]
      /** \u4f01\u4e1a\u90ae\u7bb1 */
      enterprise_email?: string
      /** \u804c\u52a1 */
      job_title?: string
      /** \u6570\u636e\u9a7b\u7559\u5730 */
      geo?: string
      /** \u804c\u7ea7ID */
      job_level_id?: string
      /** \u5e8f\u5217ID */
      job_family_id?: string
      /** \u5206\u914d\u7ed9\u7528\u6237\u7684\u5e2d\u4f4dID\u5217\u8868 */
      subscription_ids?: string[]
      /** \u865a\u7ebf\u4e0a\u7ea7ID */
      dotted_line_leader_user_ids?: string[]
    }

    export interface CreateQuery {
      /** \u6b64\u6b21\u8c03\u7528\u4e2d\u4f7f\u7528\u7684\u7528\u6237ID\u7684\u7c7b\u578b */
      user_id_type?: 'user_id' | 'union_id' | 'open_id'
      /**
       * \u6b64\u6b21\u8c03\u7528\u4e2d\u4f7f\u7528\u7684\u90e8\u95e8ID\u7684\u7c7b\u578b\u3002
       * \u4e0d\u540c ID \u7684\u8bf4\u660e\u53c2\u89c1[\u90e8\u95e8ID\u8bf4\u660e](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/department/field-overview#23857fe0)
       */
      department_id_type?: 'department_id' | 'open_department_id'
      /** \u7528\u4e8e\u5e42\u7b49\u5224\u65ad\u662f\u5426\u4e3a\u540c\u4e00\u8bf7\u6c42\uff0c\u907f\u514d\u91cd\u590d\u521b\u5efa\u3002\u5b57\u7b26\u4e32\u7c7b\u578b\uff0c\u81ea\u884c\u751f\u6210\u3002 */
      client_token?: string
    }

    export interface CreateResponse {
      user?: Lark.User
    }

    export const enum PatchRequestGender {
      /** \u4fdd\u5bc6 */
      Unkown = 0,
      /** \u7537 */
      Male = 1,
      /** \u5973 */
      Female = 2,
      /** \u5176\u4ed6 */
      Others = 3,
    }

    export interface PatchRequest {
      /** \u7528\u6237\u540d\u79f0 */
      name?: string
      /** \u82f1\u6587\u540d */
      en_name?: string
      /** \u522b\u540d */
      nickname?: string
      /** \u90ae\u7bb1 */
      email?: string
      /** \u7528\u6237\u624b\u673a\u53f7 */
      mobile?: string
      /** \u624b\u673a\u53f7\u7801\u53ef\u89c1\u6027\uff0ctrue \u4e3a\u53ef\u89c1\uff0cfalse \u4e3a\u4e0d\u53ef\u89c1\uff0c\u76ee\u524d\u9ed8\u8ba4\u4e3a true\u3002\u4e0d\u53ef\u89c1\u65f6\uff0c\u7ec4\u7ec7\u5458\u5de5\u5c06\u65e0\u6cd5\u67e5\u770b\u8be5\u5458\u5de5\u7684\u624b\u673a\u53f7\u7801 */
      mobile_visible?: boolean
      /** \u6027\u522b */
      gender?: PatchRequestGender
      /** \u5934\u50cf\u7684\u6587\u4ef6Key */
      avatar_key?: string
      /** \u7528\u6237\u6240\u5728\u90e8\u95e8ID */
      department_ids?: string[]
      /** \u7528\u6237\u76f4\u5c5e\u4e0a\u7ea7 */
      leader_user_id?: string
      /** \u57ce\u5e02 */
      city?: string
      /** \u56fd\u5bb6 */
      country?: string
      /** \u5de5\u4f4d */
      work_station?: string
      /** \u5165\u804c\u65f6\u95f4 */
      join_time?: number
      /** \u5de5\u53f7 */
      employee_no?: string
      /** \u5458\u5de5\u7c7b\u578b */
      employee_type?: number
      /** \u7528\u6237\u6392\u5e8f\u4fe1\u606f */
      orders?: Lark.UserOrder[]
      /** \u81ea\u5b9a\u4e49\u5c5e\u6027 */
      custom_attrs?: Lark.UserCustomAttr[]
      /** \u4f01\u4e1a\u90ae\u7bb1 */
      enterprise_email?: string
      /** \u804c\u52a1 */
      job_title?: string
      /** \u662f\u5426\u51bb\u7ed3\u7528\u6237 */
      is_frozen?: boolean
      /** \u804c\u7ea7ID */
      job_level_id?: string
      /** \u5e8f\u5217ID */
      job_family_id?: string
      /** \u5206\u914d\u7ed9\u7528\u6237\u7684\u5e2d\u4f4dID\u5217\u8868 */
      subscription_ids?: string[]
      /** \u865a\u7ebf\u4e0a\u7ea7ID */
      dotted_line_leader_user_ids?: string[]
    }

    export interface PatchQuery {
      /** \u6b64\u6b21\u8c03\u7528\u4e2d\u4f7f\u7528\u7684\u7528\u6237ID\u7684\u7c7b\u578b */
      user_id_type?: 'user_id' | 'union_id' | 'open_id'
      /** \u6b64\u6b21\u8c03\u7528\u4e2d\u4f7f\u7528\u7684\u90e8\u95e8ID\u7684\u7c7b\u578b */
      department_id_type?: 'department_id' | 'open_department_id'
    }

    export interface PatchResponse {
      user?: Lark.User
    }

    export interface UpdateUserIdRequest {
      /** \u81ea\u5b9a\u4e49\u65b0\u7528\u6237ID */
      new_user_id: string
    }

    export interface UpdateUserIdQuery {
      /** \u6b64\u6b21\u8c03\u7528\u4e2d\u4f7f\u7528\u7684\u7528\u6237ID\u7684\u7c7b\u578b */
      user_id_type?: 'user_id' | 'union_id' | 'open_id'
    }

    export interface GetQuery {
      /** \u6b64\u6b21\u8c03\u7528\u4e2d\u4f7f\u7528\u7684\u7528\u6237ID\u7684\u7c7b\u578b */
      user_id_type?: 'user_id' | 'union_id' | 'open_id'
      /**
       * \u6b64\u6b21\u8c03\u7528\u4e2d\u4f7f\u7528\u7684\u90e8\u95e8ID\u7684\u7c7b\u578b
       * \u4e0d\u540c ID \u7684\u8bf4\u660e [\u90e8\u95e8ID\u8bf4\u660e](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/department/field-overview#23857fe0)
       */
      department_id_type?: 'department_id' | 'open_department_id'
    }

    export interface GetResponse {
      user?: Lark.User
    }

    export interface BatchQuery {
      /** \u8981\u67e5\u8be2\u7684\u7528\u6237ID\u5217\u8868 */
      user_ids: string[]
      /** \u6307\u5b9a\u8bf7\u6c42\u4e2d\u7528\u6237ID\u7c7b\u578b */
      user_id_type?: 'open_id' | 'union_id' | 'user_id'
      /** \u6307\u5b9a\u67e5\u8be2\u7ed3\u679c\u4e2d\u7528\u6237\u5173\u8054\u7684\u90e8\u95e8ID\u7c7b\u578b */
      department_id_type?: 'open_department_id' | 'department_id'
    }

    export interface BatchResponse {
      /** \u67e5\u8be2\u5230\u7684\u7528\u6237\u4fe1\u606f\uff0c\u5176\u4e2d\u5f02\u5e38\u7684\u7528\u6237ID\u4e0d\u8fd4\u56de\u7ed3\u679c\u3002 */
      items?: Lark.User[]
    }

    export interface FindByDepartmentQuery extends Pagination {
      /** \u6b64\u6b21\u8c03\u7528\u4e2d\u4f7f\u7528\u7684\u7528\u6237ID\u7684\u7c7b\u578b */
      user_id_type?: 'user_id' | 'union_id' | 'open_id'
      /**
       * \u6b64\u6b21\u8c03\u7528\u4e2d\u4f7f\u7528\u7684\u90e8\u95e8ID\u7684\u7c7b\u578b
       * \u90e8\u95e8ID\u7c7b\u578b\u7684\u533a\u522b\u53c2\u89c1[\u90e8\u95e8ID\u8bf4\u660e](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/department/field-overview#23857fe0)
       */
      department_id_type?: 'department_id' | 'open_department_id'
      /**
       * \u586b\u5199\u8be5\u5b57\u6bb5\u8868\u793a\u83b7\u53d6\u8be5\u90e8\u95e8\u4e0b\u7528\u6237\uff0c\u5fc5\u586b\u3002\u6839\u90e8\u95e8\u7684\u90e8\u95e8ID\u4e3a0\u3002
       * ID\u503c\u4e0e\u67e5\u8be2\u53c2\u6570\u4e2d\u7684department_id_type \u5bf9\u5e94\u3002
       * \u4e0d\u540c ID \u7684\u8bf4\u660e\u4e0edepartment_id\u7684\u83b7\u53d6\u65b9\u5f0f\u53c2\u89c1 [\u90e8\u95e8ID\u8bf4\u660e](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/department/field-overview#23857fe0)
       */
      department_id: string
    }

    export interface BatchGetIdRequest {
      /**
       * \u8981\u67e5\u8be2\u7684\u7528\u6237\u90ae\u7bb1\uff0c\u6700\u591a 50 \u6761\u3002
       * \u6ce8\u610f\uff0cemails\u4e0emobiles\u76f8\u4e92\u72ec\u7acb\uff0c\u6bcf\u6761\u7528\u6237\u90ae\u7bb1\u8fd4\u56de\u5bf9\u5e94\u7684\u7528\u6237ID\u3002
       * \u672c\u63a5\u53e3\u8fd4\u56de\u7684\u7528\u6237ID\u6570\u91cf\u4e3aemails\u6570\u91cf\u4e0emobiles\u6570\u91cf\u7684\u548c\u3002
       */
      emails?: string[]
      /**
       * \u8981\u67e5\u8be2\u7684\u7528\u6237\u624b\u673a\u53f7\uff0c\u6700\u591a 50 \u6761\u3002
       * \u6ce8\u610f
       * 1. emails\u4e0emobiles\u76f8\u4e92\u72ec\u7acb\uff0c\u6bcf\u6761\u7528\u6237\u624b\u673a\u53f7\u8fd4\u56de\u5bf9\u5e94\u7684\u7528\u6237ID\u3002
       * 2.  \u975e\u4e2d\u56fd\u5927\u9646\u5730\u533a\u7684\u624b\u673a\u53f7\u9700\u8981\u6dfb\u52a0\u4ee5 “+” \u5f00\u5934\u7684\u56fd\u5bb6 / \u5730\u533a\u4ee3\u7801\u3002
       */
      mobiles?: string[]
      /** \u67e5\u8be2\u7ed3\u679c\u5305\u542b\u79bb\u804c\u5458\u5de5\uff0c\u53ef\u67e5\u8be2\u79bb\u804c\u7528\u6237\u7684ID */
      include_resigned?: boolean
    }

    export interface BatchGetIdQuery {
      /** \u8fd4\u56de\u7684\u7528\u6237ID\u7684\u7c7b\u578b */
      user_id_type?: 'open_id' | 'union_id' | 'user_id'
    }

    export interface BatchGetIdResponse {
      /** \u624b\u673a\u53f7\u6216\u8005\u90ae\u7bb1\u5bf9\u5e94\u7684\u7528\u6237id\u4fe1\u606f */
      user_list?: Lark.UserContactInfo[]
    }

    export interface DeleteRequest {
      /** \u90e8\u95e8\u7fa4\u63a5\u6536\u8005\u3002\u88ab\u5220\u9664\u7528\u6237\u4e3a\u90e8\u95e8\u7fa4\u7fa4\u4e3b\u65f6\uff0c\u8f6c\u8ba9\u7fa4\u4e3b\u7ed9\u6307\u5b9a\u63a5\u6536\u8005\uff0c\u4e0d\u6307\u5b9a\u63a5\u6536\u8005\u5219\u9ed8\u8ba4\u8f6c\u8ba9\u7ed9\u7fa4\u5185\u7b2c\u4e00\u4e2a\u5165\u7fa4\u7684\u4eba */
      department_chat_acceptor_user_id?: string
      /** \u5916\u90e8\u7fa4\u63a5\u6536\u8005\u3002\u88ab\u5220\u9664\u7528\u6237\u4e3a\u5916\u90e8\u7fa4\u7fa4\u4e3b\u65f6\uff0c\u8f6c\u8ba9\u7fa4\u4e3b\u7ed9\u6307\u5b9a\u63a5\u6536\u8005\uff0c\u4e0d\u6307\u5b9a\u63a5\u6536\u8005\u5219\u9ed8\u8ba4\u8f6c\u8ba9\u7ed9\u7fa4\u5185\u4e0e\u88ab\u5220\u9664\u7528\u6237\u5728\u540c\u4e00\u7ec4\u7ec7\u7684\u7b2c\u4e00\u4e2a\u5165\u7fa4\u7684\u4eba\uff0c\u5982\u679c\u7ec4\u7ec7\u5185\u53ea\u6709\u8be5\u7528\u6237\u5728\u7fa4\u91cc\uff0c\u5219\u89e3\u6563\u5916\u90e8\u7fa4 */
      external_chat_acceptor_user_id?: string
      /** \u6587\u6863\u63a5\u6536\u8005\u3002\u7528\u6237\u88ab\u5220\u9664\u65f6\uff0c\u5176\u62e5\u6709\u7684\u6587\u6863\u8f6c\u8ba9\u7ed9\u63a5\u6536\u8005\u3002\u4e0d\u6307\u5b9a\u63a5\u6536\u8005\u5219\u9ed8\u8ba4\u8f6c\u8ba9\u7ed9\u76f4\u5c5e\u4e0a\u7ea7\uff0c\u5982\u679c\u65e0\u76f4\u5c5e\u4e0a\u7ea7\u5219\u5c06\u6587\u6863\u8d44\u6e90\u4fdd\u7559\u5728\u8be5\u7528\u6237\u540d\u4e0b\u3002 */
      docs_acceptor_user_id?: string
      /** \u65e5\u7a0b\u63a5\u6536\u8005\u3002\u7528\u6237\u88ab\u5220\u9664\u65f6\uff0c\u5176\u62e5\u6709\u7684\u65e5\u7a0b\u8f6c\u8ba9\u7ed9\u63a5\u6536\u8005\uff0c\u4e0d\u6307\u5b9a\u63a5\u6536\u8005\u5219\u9ed8\u8ba4\u8f6c\u8ba9\u7ed9\u76f4\u5c5e\u4e0a\u7ea7\uff0c\u5982\u679c\u65e0\u76f4\u5c5e\u4e0a\u7ea7\u5219\u76f4\u63a5\u5220\u9664\u65e5\u7a0b\u8d44\u6e90\u3002 */
      calendar_acceptor_user_id?: string
      /** \u5e94\u7528\u63a5\u53d7\u8005\u3002\u7528\u6237\u88ab\u5220\u9664\u65f6\uff0c\u5176\u521b\u5efa\u7684\u5e94\u7528\u8f6c\u8ba9\u7ed9\u63a5\u6536\u8005\uff0c\u4e0d\u6307\u5b9a\u63a5\u6536\u8005\u5219\u9ed8\u8ba4\u8f6c\u8ba9\u7ed9\u76f4\u5c5e\u4e0a\u7ea7\u3002\u5982\u679c\u65e0\u76f4\u5c5e\u4e0a\u7ea7\u5219\u4fdd\u7559\u5e94\u7528\u5728\u8be5\u7528\u6237\u540d\u4e0b\uff0c\u4f46\u8be5\u7528\u6237\u65e0\u6cd5\u767b\u5f55\u5f00\u53d1\u8005\u540e\u53f0\u8fdb\u884c\u5e94\u7528\u7ba1\u7406\uff0c\u7ba1\u7406\u5458\u53ef\u4ee5\u5728\u7ba1\u7406\u540e\u53f0\u624b\u52a8\u8f6c\u79fb\u5e94\u7528\u7ed9\u5176\u4ed6\u4eba\u3002 */
      application_acceptor_user_id?: string
      /** \u5999\u8bb0\u63a5\u6536\u8005\u3002\u7528\u6237\u88ab\u5220\u9664\u65f6\uff0c\u5176\u62e5\u6709\u7684\u5999\u8bb0\u8d44\u6e90\u8f6c\u8ba9\u7ed9\u63a5\u6536\u8005\u3002\u5982\u679c\u4e0d\u6307\u5b9a\u63a5\u6536\u8005\uff0c\u5219\u9ed8\u8ba4\u8f6c\u8ba9\u7ed9\u76f4\u5c5e\u4e0a\u7ea7\u3002\u5982\u679c\u65e0\u76f4\u5c5e\u4e0a\u7ea7\u5219\u5c06\u5999\u8bb0\u4fdd\u7559\u5728\u8be5\u7528\u6237\u540d\u4e0b\u3002 */
      minutes_acceptor_user_id?: string
      /** \u98de\u4e66\u95ee\u5377\u63a5\u6536\u8005\u3002\u7528\u6237\u88ab\u5220\u9664\u65f6\uff0c\u5176\u62e5\u6709\u7684\u98de\u4e66\u95ee\u5377\u8d44\u6e90\u8f6c\u8ba9\u7ed9\u63a5\u6536\u8005\uff0c\u4e0d\u6307\u5b9a\u63a5\u6536\u8005\u5219\u9ed8\u8ba4\u8f6c\u8ba9\u7ed9\u76f4\u5c5e\u4e0a\u7ea7\uff0c\u5982\u679c\u65e0\u76f4\u5c5e\u4e0a\u7ea7\u5219\u76f4\u63a5\u5220\u9664\u98de\u4e66\u95ee\u5377\u8d44\u6e90\u3002 */
      survey_acceptor_user_id?: string
      /** \u7528\u6237\u90ae\u4ef6\u8d44\u6e90\u5904\u7406\u65b9\u5f0f\u3002\u7528\u6237\u88ab\u5220\u9664\u65f6\uff0c\u6839\u636e\u4f20\u9012\u7684\u64cd\u4f5c\u6307\u4ee4\u5bf9\u5176\u62e5\u6709\u7684\u90ae\u4ef6\u8d44\u6e90\u505a\u5bf9\u5e94\u5904\u7406\u3002\u672a\u4f20\u9012\u6307\u4ee4\u65f6\u9ed8\u8ba4\u5c06\u90ae\u4ef6\u8d44\u6e90\u8f6c\u8ba9\u7ed9\u76f4\u5c5e\u4e0a\u7ea7\uff0c\u5982\u679c\u65e0\u76f4\u5c5e\u4e0a\u7ea7\u5219\u4fdd\u7559\u90ae\u4ef6\u8d44\u6e90\u5728\u8be5\u7528\u6237\u540d\u4e0b\u3002 */
      email_acceptor?: Lark.ResourceAcceptor
      /** \u7528\u6237\u96c6\u6210\u5e73\u53f0\u8d44\u6e90\u63a5\u6536\u8005 */
      anycross_acceptor_user_id?: string
    }

    export interface DeleteQuery {
      /** \u6b64\u6b21\u8c03\u7528\u4e2d\u4f7f\u7528\u7684\u7528\u6237ID\u7684\u7c7b\u578b */
      user_id_type?: 'user_id' | 'union_id' | 'open_id'
    }

    export interface ResurrectRequest {
      /** \u6307\u5b9a\u6062\u590d\u540e\u7528\u6237\u6240\u5728\u90e8\u95e8 */
      departments?: Lark.UserDepartmentInfo[]
      /** \u6307\u5b9a\u6062\u590d\u540e\u5206\u914d\u7684\u5e2d\u4f4d */
      subscription_ids?: string[]
    }

    export interface ResurrectQuery {
      /** \u7528\u6237id\u7c7b\u578b */
      user_id_type?: 'open_id' | 'union_id' | 'user_id'
      /** \u90e8\u95e8id\u7c7b\u578b */
      department_id_type?: 'department_id' | 'open_department_id'
    }

    export interface ListQuery extends Pagination {
      /** \u6b64\u6b21\u8c03\u7528\u4e2d\u4f7f\u7528\u7684\u7528\u6237ID\u7684\u7c7b\u578b */
      user_id_type?: 'user_id' | 'union_id' | 'open_id'
      /** \u6b64\u6b21\u8c03\u7528\u4e2d\u4f7f\u7528\u7684\u90e8\u95e8ID\u7684\u7c7b\u578b */
      department_id_type?: 'department_id' | 'open_department_id'
      /** \u586b\u5199\u8be5\u5b57\u6bb5\u8868\u793a\u83b7\u53d6\u90e8\u95e8\u4e0b\u6240\u6709\u7528\u6237\uff0c\u9009\u586b\u3002 */
      department_id?: string
    }

    export const enum UpdateRequestGender {
      /** \u4fdd\u5bc6 */
      Unkown = 0,
      /** \u7537 */
      Male = 1,
      /** \u5973 */
      Female = 2,
      /** \u5176\u4ed6 */
      Others = 3,
    }

    export interface UpdateRequest {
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
      gender?: UpdateRequestGender
      /** \u5934\u50cf\u7684\u6587\u4ef6Key */
      avatar_key?: string
      /** \u7528\u6237\u6240\u5728\u90e8\u95e8ID */
      department_ids: string[]
      /** \u7528\u6237\u76f4\u5c5e\u4e0a\u7ea7 */
      leader_user_id?: string
      /** \u57ce\u5e02 */
      city?: string
      /** \u56fd\u5bb6 */
      country?: string
      /** \u5de5\u4f4d */
      work_station?: string
      /** \u5165\u804c\u65f6\u95f4 */
      join_time?: number
      /** \u5de5\u53f7 */
      employee_no?: string
      /** \u5458\u5de5\u7c7b\u578b */
      employee_type: number
      /** \u7528\u6237\u6392\u5e8f\u4fe1\u606f */
      orders?: Lark.UserOrder[]
      /** \u81ea\u5b9a\u4e49\u5c5e\u6027 */
      custom_attrs?: Lark.UserCustomAttr[]
      /** \u4f01\u4e1a\u90ae\u7bb1 */
      enterprise_email?: string
      /** \u804c\u52a1 */
      job_title?: string
      /** \u662f\u5426\u51bb\u7ed3\u7528\u6237 */
      is_frozen?: boolean
    }

    export interface UpdateQuery {
      /** \u6b64\u6b21\u8c03\u7528\u4e2d\u4f7f\u7528\u7684\u7528\u6237ID\u7684\u7c7b\u578b */
      user_id_type?: 'user_id' | 'union_id' | 'open_id'
      /** \u6b64\u6b21\u8c03\u7528\u4e2d\u4f7f\u7528\u7684\u90e8\u95e8ID\u7684\u7c7b\u578b */
      department_id_type?: 'department_id' | 'open_department_id'
    }

    export interface UpdateResponse {
      user?: Lark.User
    }
  }

  export namespace Group {
    export interface Methods {
      member: Member.Methods
      /**
       * \u521b\u5efa\u7528\u6237\u7ec4
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/group/create
       */
      create(body: CreateRequest, query?: CreateQuery): Promise<CreateResponse>
      /**
       * \u66f4\u65b0\u7528\u6237\u7ec4
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/group/patch
       */
      patch(group_id: string, body: PatchRequest, query?: PatchQuery): Promise<void>
      /**
       * \u67e5\u8be2\u6307\u5b9a\u7528\u6237\u7ec4
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/group/get
       */
      get(group_id: string, query?: GetQuery): Promise<GetResponse>
      /**
       * \u67e5\u8be2\u7528\u6237\u7ec4\u5217\u8868
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/group/simplelist
       */
      simplelist(query?: SimplelistQuery): Paginated<Lark.Group, 'grouplist'>
      /**
       * \u67e5\u8be2\u7528\u6237\u6240\u5c5e\u7528\u6237\u7ec4
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/group/member_belong
       */
      memberBelong(query?: MemberBelongQuery): Paginated<string, 'group_list'>
      /**
       * \u5220\u9664\u7528\u6237\u7ec4
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/group/delete
       */
      delete(group_id: string): Promise<void>
    }

    export const enum CreateRequestType {
      /** \u666e\u901a\u7528\u6237\u7ec4 */
      Assign = 1,
      /** \u52a8\u6001\u7528\u6237\u7ec4 */
      Dynamic = 2,
    }

    export interface CreateRequest {
      /** \u7528\u6237\u7ec4\u7684\u540d\u5b57\uff0c\u4f01\u4e1a\u5185\u552f\u4e00\uff0c\u6700\u5927\u957f\u5ea6\uff1a100 \u5b57\u7b26 */
      name: string
      /** \u7528\u6237\u7ec4\u63cf\u8ff0 */
      description?: string
      /** \u7528\u6237\u7ec4\u7684\u7c7b\u578b\u3002\u9ed8\u8ba4\u4e3a1\u8868\u793a\u666e\u901a\u7528\u6237\u7ec4 */
      type?: CreateRequestType
      /**
       * \u81ea\u5b9a\u4e49\u7528\u6237\u7ec4ID\uff0c\u53ef\u5728\u521b\u5efa\u65f6\u81ea\u5b9a\u4e49\uff0c\u4e0d\u81ea\u5b9a\u4e49\u5219\u7531\u7cfb\u7edf\u81ea\u52a8\u751f\u6210\uff0c\u5df2\u521b\u5efa\u7528\u6237\u7ec4\u4e0d\u5141\u8bb8\u4fee\u6539 group_id \u3002
       * \u81ea\u5b9a\u4e49group_id\u6570\u636e\u6821\u9a8c\u89c4\u5219\uff1a
       * \u6700\u5927\u957f\u5ea6\uff1a64 \u5b57\u7b26
       * \u6821\u9a8c\u89c4\u5219\uff1a\u6570\u5b57\u3001\u5927\u5c0f\u5199\u5b57\u6bcd\u7684\u7ec4\u5408\uff0c\u4e0d\u80fd\u5305\u542b\u7a7a\u683c
       */
      group_id?: string
    }

    export interface CreateQuery {
      /** \u6b64\u6b21\u8c03\u7528\u4e2d\u4f7f\u7528\u7684\u7528\u6237ID\u7684\u7c7b\u578b */
      user_id_type?: 'user_id' | 'union_id' | 'open_id'
      /** \u6b64\u6b21\u8c03\u7528\u4e2d\u4f7f\u7528\u7684\u90e8\u95e8ID\u7684\u7c7b\u578b */
      department_id_type?: 'open_department_id' | 'department_id'
    }

    export interface CreateResponse {
      /** \u7528\u6237\u7ec4ID */
      group_id: string
    }

    export interface PatchRequest {
      /** \u7528\u6237\u7ec4\u7684\u540d\u5b57\uff0c\u4f01\u4e1a\u5185\u552f\u4e00\uff0c\u6700\u5927\u957f\u5ea6\uff1a100 \u5b57\u7b26 */
      name?: string
      /**
       * \u7528\u6237\u7ec4\u63cf\u8ff0\u4fe1\u606f
       * \u6700\u5927\u957f\u5ea6\uff1a500 \u5b57
       */
      description?: string
    }

    export interface PatchQuery {
      /** \u6b64\u6b21\u8c03\u7528\u4e2d\u4f7f\u7528\u7684\u7528\u6237ID\u7684\u7c7b\u578b */
      user_id_type?: 'user_id' | 'union_id' | 'open_id'
      /** \u6b64\u6b21\u8c03\u7528\u4e2d\u4f7f\u7528\u7684\u90e8\u95e8ID\u7684\u7c7b\u578b */
      department_id_type?: 'department_id' | 'open_department_id'
    }

    export interface GetQuery {
      /** \u6b64\u6b21\u8c03\u7528\u4e2d\u4f7f\u7528\u7684\u7528\u6237ID\u7684\u7c7b\u578b */
      user_id_type?: 'user_id' | 'union_id' | 'open_id'
      /** \u6b64\u6b21\u8c03\u7528\u4e2d\u4f7f\u7528\u7684\u90e8\u95e8ID\u7684\u7c7b\u578b */
      department_id_type?: 'open_department_id' | 'department_id'
    }

    export interface GetResponse {
      /** \u7528\u6237\u7ec4\u8be6\u60c5 */
      group: Lark.Group
    }

    export const enum SimplelistQueryType {
      /** \u666e\u901a\u7528\u6237\u7ec4 */
      Assign = 1,
      /** \u52a8\u6001\u7528\u6237\u7ec4 */
      Dynamic = 2,
    }

    export interface SimplelistQuery extends Pagination {
      /** \u7528\u6237\u7ec4\u7c7b\u578b */
      type?: SimplelistQueryType
    }

    export const enum MemberBelongQueryGroupType {
      /** \u666e\u901a\u7528\u6237\u7ec4 */
      Assign = 1,
      /** \u52a8\u6001\u7528\u6237\u7ec4 */
      Dynamic = 2,
    }

    export interface MemberBelongQuery extends Pagination {
      /** \u6210\u5458ID */
      member_id: string
      /** \u6210\u5458ID\u7c7b\u578b */
      member_id_type?: 'open_id' | 'union_id' | 'user_id'
      /** \u6b32\u83b7\u53d6\u7684\u7528\u6237\u7ec4\u7c7b\u578b */
      group_type?: MemberBelongQueryGroupType
    }

    export namespace Member {
      export interface Methods {
        /**
         * \u6dfb\u52a0\u7528\u6237\u7ec4\u6210\u5458
         * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/group-member/add
         */
        add(group_id: string, body: AddRequest): Promise<void>
        /**
         * \u6279\u91cf\u6dfb\u52a0\u7528\u6237\u7ec4\u6210\u5458
         * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/group-member/batch_add
         */
        batchAdd(group_id: string, body: BatchAddRequest): Promise<BatchAddResponse>
        /**
         * \u67e5\u8be2\u7528\u6237\u7ec4\u6210\u5458\u5217\u8868
         * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/group-member/simplelist
         */
        simplelist(group_id: string, query?: SimplelistQuery): Paginated<Lark.Memberlist, 'memberlist'>
        /**
         * \u79fb\u9664\u7528\u6237\u7ec4\u6210\u5458
         * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/group-member/remove
         */
        remove(group_id: string, body: RemoveRequest): Promise<void>
        /**
         * \u6279\u91cf\u79fb\u9664\u7528\u6237\u7ec4\u6210\u5458
         * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/group-member/batch_remove
         */
        batchRemove(group_id: string, body: BatchRemoveRequest): Promise<void>
      }

      export interface AddRequest {
        /** \u7528\u6237\u7ec4\u6210\u5458\u7684\u7c7b\u578b\uff0c\u53d6\u503c\u4e3a user */
        member_type: 'user'
        /** \u5f53member_type =user\u65f6\u5019\uff0cmember_id_type\u8868\u793auser_id_type\uff0c\u679a\u4e3e\u503c\u4e3aopen_id, union_id, user_id */
        member_id_type: 'open_id' | 'union_id' | 'user_id'
        /** \u6dfb\u52a0\u7684\u6210\u5458ID */
        member_id: string
      }

      export interface BatchAddRequest {
        /** \u5f85\u6dfb\u52a0\u6210\u5458 */
        members?: Lark.Memberlist[]
      }

      export interface BatchAddResponse {
        /** \u6210\u5458\u6dfb\u52a0\u64cd\u4f5c\u7ed3\u679c */
        results?: Lark.MemberResult[]
      }

      export interface SimplelistQuery extends Pagination {
        /**
         * \u6b32\u83b7\u53d6\u6210\u5458ID\u7c7b\u578b\u3002
         * \u5f53member_type=user\u65f6\u5019\uff0cmember_id_type\u8868\u793auser_id_type\uff0c\u679a\u4e3e\u503copen_id, union_id\u548cuser_id\u3002
         * \u5f53member_type=department\u65f6\u5019\uff0cmember_id_type\u8868\u793adepartment_id_type\uff0c\u679a\u4e3e\u503copen_id\u548cdepartment_id\u3002
         */
        member_id_type?: 'open_id' | 'union_id' | 'user_id' | 'department_id'
        /** \u6b32\u83b7\u53d6\u7684\u7528\u6237\u7ec4\u6210\u5458\u7c7b\u578b\u3002 */
        member_type?: 'user' | 'department'
      }

      export interface RemoveRequest {
        /** \u7528\u6237\u7ec4\u6210\u5458\u7684\u7c7b\u578b\uff0c\u53d6\u503c\u4e3a user */
        member_type: 'user'
        /** \u64cd\u4f5c\u79fb\u9664\u7684\u7528\u6237\u7ec4\u6210\u5458ID */
        member_id: string
        /** \u5f53member_type =user\u65f6\u5019\uff0cmember_id_type\u8868\u793auser_id_type\uff0c\u679a\u4e3e\u503c\u4e3aopen_id, union_id, user_id */
        member_id_type: 'open_id' | 'union_id' | 'user_id'
      }

      export interface BatchRemoveRequest {
        /** \u5f85\u79fb\u9664\u6210\u5458 */
        members: Lark.Memberlist[]
      }
    }
  }

  export namespace CustomAttr {
    export interface Methods {
      /**
       * \u83b7\u53d6\u4f01\u4e1a\u81ea\u5b9a\u4e49\u7528\u6237\u5b57\u6bb5
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/custom_attr/list
       */
      list(query?: Pagination): Paginated<Lark.CustomAttr>
    }
  }

  export namespace EmployeeTypeEnum {
    export interface Methods {
      /**
       * \u65b0\u589e\u4eba\u5458\u7c7b\u578b
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/employee_type_enum/create
       */
      create(body: CreateRequest): Promise<CreateResponse>
      /**
       * \u66f4\u65b0\u4eba\u5458\u7c7b\u578b
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/employee_type_enum/update
       */
      update(enum_id: string, body: UpdateRequest): Promise<UpdateResponse>
      /**
       * \u67e5\u8be2\u4eba\u5458\u7c7b\u578b
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/employee_type_enum/list
       */
      list(query?: Pagination): Paginated<Lark.EmployeeTypeEnum>
      /**
       * \u5220\u9664\u4eba\u5458\u7c7b\u578b
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/employee_type_enum/delete
       */
      delete(enum_id: string): Promise<void>
    }

    export const enum CreateRequestEnumType {
      /** \u5185\u7f6e\u7c7b\u578b */
      Defualt = 1,
      /** \u81ea\u5b9a\u4e49 */
      Custom = 2,
    }

    export const enum CreateRequestEnumStatus {
      /** \u6fc0\u6d3b */
      Active = 1,
      /** \u672a\u6fc0\u6d3b */
      Inactive = 2,
    }

    export interface CreateRequest {
      /** \u679a\u4e3e\u5185\u5bb9 */
      content: string
      /** \u7c7b\u578b */
      enum_type: CreateRequestEnumType
      /** \u7c7b\u578b */
      enum_status: CreateRequestEnumStatus
      /** i18n\u5b9a\u4e49 */
      i18n_content?: Lark.I18nContent[]
    }

    export interface CreateResponse {
      /** \u521b\u5efa\u4eba\u5458\u7c7b\u578b\u63a5\u53e3 */
      employee_type_enum?: Lark.EmployeeTypeEnum
    }

    export const enum UpdateRequestEnumType {
      /** \u5185\u7f6e\u7c7b\u578b */
      Defualt = 1,
      /** \u81ea\u5b9a\u4e49 */
      Custom = 2,
    }

    export const enum UpdateRequestEnumStatus {
      /** \u6fc0\u6d3b */
      Active = 1,
      /** \u672a\u6fc0\u6d3b */
      Inactive = 2,
    }

    export interface UpdateRequest {
      /** \u679a\u4e3e\u5185\u5bb9 */
      content: string
      /** \u7c7b\u578b */
      enum_type: UpdateRequestEnumType
      /** \u7c7b\u578b */
      enum_status: UpdateRequestEnumStatus
      /** i18n\u5b9a\u4e49 */
      i18n_content?: Lark.I18nContent[]
    }

    export interface UpdateResponse {
      employee_type_enum?: Lark.EmployeeTypeEnum
    }
  }

  export namespace Department {
    export interface Methods {
      /**
       * \u521b\u5efa\u90e8\u95e8
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/department/create
       */
      create(body: CreateRequest, query?: CreateQuery): Promise<CreateResponse>
      /**
       * \u4fee\u6539\u90e8\u95e8\u90e8\u5206\u4fe1\u606f
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/department/patch
       */
      patch(department_id: string, body: PatchRequest, query?: PatchQuery): Promise<PatchResponse>
      /**
       * \u66f4\u65b0\u90e8\u95e8\u6240\u6709\u4fe1\u606f
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/department/update
       */
      update(department_id: string, body: UpdateRequest, query?: UpdateQuery): Promise<UpdateResponse>
      /**
       * \u66f4\u65b0\u90e8\u95e8 ID
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/department/update_department_id
       */
      updateDepartmentId(department_id: string, body: UpdateDepartmentIdRequest, query?: UpdateDepartmentIdQuery): Promise<void>
      /**
       * \u90e8\u95e8\u7fa4\u8f6c\u4e3a\u666e\u901a\u7fa4
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/department/unbind_department_chat
       */
      unbindDepartmentChat(body: UnbindDepartmentChatRequest, query?: UnbindDepartmentChatQuery): Promise<void>
      /**
       * \u83b7\u53d6\u5355\u4e2a\u90e8\u95e8\u4fe1\u606f
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/department/get
       */
      get(department_id: string, query?: GetQuery): Promise<GetResponse>
      /**
       * \u6279\u91cf\u83b7\u53d6\u90e8\u95e8\u4fe1\u606f
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/department/batch
       */
      batch(query?: BatchQuery): Promise<BatchResponse>
      /**
       * \u83b7\u53d6\u5b50\u90e8\u95e8\u5217\u8868
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/department/children
       */
      children(department_id: string, query?: ChildrenQuery): Paginated<Lark.Department>
      /**
       * \u83b7\u53d6\u7236\u90e8\u95e8\u4fe1\u606f
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/department/parent
       */
      parent(query?: ParentQuery): Paginated<Lark.Department>
      /**
       * \u641c\u7d22\u90e8\u95e8
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/department/search
       */
      search(body: SearchRequest, query?: SearchQuery): Paginated<Lark.Department>
      /**
       * \u5220\u9664\u90e8\u95e8
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/department/delete
       */
      delete(department_id: string, query?: DeleteQuery): Promise<void>
      /**
       * \u83b7\u53d6\u90e8\u95e8\u4fe1\u606f\u5217\u8868
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/department/list
       */
      list(query?: ListQuery): Paginated<Lark.Department>
    }

    export interface CreateRequest {
      /** \u90e8\u95e8\u540d\u79f0 */
      name: string
      /** \u56fd\u9645\u5316\u7684\u90e8\u95e8\u540d\u79f0 */
      i18n_name?: Lark.DepartmentI18nName
      /** \u7236\u90e8\u95e8\u7684ID */
      parent_department_id: string
      /** \u672c\u90e8\u95e8\u7684\u81ea\u5b9a\u4e49\u90e8\u95e8ID */
      department_id?: string
      /** \u90e8\u95e8\u4e3b\u7ba1\u7528\u6237ID */
      leader_user_id?: string
      /** \u90e8\u95e8\u7684\u6392\u5e8f */
      order?: string
      /** \u662f\u5426\u521b\u5efa\u90e8\u95e8\u7fa4\uff0c\u9ed8\u8ba4\u4e0d\u521b\u5efa */
      create_group_chat?: boolean
      /** \u90e8\u95e8\u8d1f\u8d23\u4eba */
      leaders?: Lark.DepartmentLeader[]
      /** \u90e8\u95e8\u7fa4\u96c7\u5458\u7c7b\u578b\u9650\u5236 */
      group_chat_employee_types?: number[]
      /** \u90e8\u95e8HRBP */
      department_hrbps?: string[]
    }

    export interface CreateQuery {
      /** \u6b64\u6b21\u8c03\u7528\u4e2d\u4f7f\u7528\u7684\u7528\u6237ID\u7684\u7c7b\u578b */
      user_id_type?: 'user_id' | 'union_id' | 'open_id'
      /**
       * \u6b64\u6b21\u8c03\u7528\u4e2d\u4f7f\u7528\u7684\u90e8\u95e8ID\u7684\u7c7b\u578b
       * \u4e0d\u540c ID \u7684\u8bf4\u660e\u53c2\u89c1[\u90e8\u95e8ID\u8bf4\u660e](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/department/field-overview#23857fe0)
       */
      department_id_type?: 'department_id' | 'open_department_id'
      /** \u7528\u4e8e\u5e42\u7b49\u5224\u65ad\u662f\u5426\u4e3a\u540c\u4e00\u8bf7\u6c42\uff0c\u907f\u514d\u91cd\u590d\u521b\u5efa\u3002\u5b57\u7b26\u4e32\u7c7b\u578b\uff0c\u81ea\u884c\u751f\u6210\u3002 */
      client_token?: string
    }

    export interface CreateResponse {
      department?: Lark.Department
    }

    export interface PatchRequest {
      /** \u90e8\u95e8\u540d */
      name?: string
      /** \u56fd\u9645\u5316\u7684\u90e8\u95e8\u540d\u79f0 */
      i18n_name?: Lark.DepartmentI18nName
      /** \u7236\u90e8\u95e8ID */
      parent_department_id?: string
      /** leaderID */
      leader_user_id?: string
      /** \u90e8\u95e8\u7684\u6392\u5e8f */
      order?: string
      /** \u662f\u5426\u521b\u5efa\u90e8\u95e8\u7fa4\uff0c\u9ed8\u8ba4\u4e0d\u521b\u5efa */
      create_group_chat?: boolean
      /** \u90e8\u95e8\u8d1f\u8d23\u4eba */
      leaders?: Lark.DepartmentLeader[]
      /** \u90e8\u95e8\u7fa4\u96c7\u5458\u7c7b\u578b\u9650\u5236 */
      group_chat_employee_types?: number[]
      /** \u90e8\u95e8HRBP */
      department_hrbps?: string[]
    }

    export interface PatchQuery {
      /** \u6b64\u6b21\u8c03\u7528\u4e2d\u4f7f\u7528\u7684\u7528\u6237ID\u7684\u7c7b\u578b */
      user_id_type?: 'user_id' | 'union_id' | 'open_id'
      /** \u6b64\u6b21\u8c03\u7528\u4e2d\u4f7f\u7528\u7684\u90e8\u95e8ID\u7684\u7c7b\u578b */
      department_id_type?: 'department_id' | 'open_department_id'
    }

    export interface PatchResponse {
      department?: Lark.Department
    }

    export interface UpdateRequest {
      /** \u90e8\u95e8\u540d\u79f0 */
      name: string
      /** \u56fd\u9645\u5316\u7684\u90e8\u95e8\u540d\u79f0 */
      i18n_name?: Lark.DepartmentI18nName
      /** \u7236\u90e8\u95e8ID */
      parent_department_id: string
      /** LeaderID */
      leader_user_id?: string
      /** \u90e8\u95e8\u7684\u6392\u5e8f */
      order?: string
      /** \u662f\u5426\u521b\u5efa\u90e8\u95e8\u7fa4\uff0c\u9ed8\u8ba4\u4e0d\u521b\u5efa */
      create_group_chat?: boolean
      /** \u90e8\u95e8\u8d1f\u8d23\u4eba */
      leaders?: Lark.DepartmentLeader[]
      /** \u90e8\u95e8\u7fa4\u96c7\u5458\u7c7b\u578b\u9650\u5236 */
      group_chat_employee_types?: number[]
    }

    export interface UpdateQuery {
      /** \u6b64\u6b21\u8c03\u7528\u4e2d\u4f7f\u7528\u7684\u7528\u6237ID\u7684\u7c7b\u578b */
      user_id_type?: 'user_id' | 'union_id' | 'open_id'
      /** \u6b64\u6b21\u8c03\u7528\u4e2d\u4f7f\u7528\u7684\u90e8\u95e8ID\u7684\u7c7b\u578b */
      department_id_type?: 'department_id' | 'open_department_id'
    }

    export interface UpdateResponse {
      department?: Lark.Department
    }

    export interface UpdateDepartmentIdRequest {
      /** \u672c\u90e8\u95e8\u7684\u81ea\u5b9a\u4e49\u90e8\u95e8\u65b0ID */
      new_department_id: string
    }

    export interface UpdateDepartmentIdQuery {
      /** \u6b64\u6b21\u8c03\u7528\u4e2d\u4f7f\u7528\u7684\u90e8\u95e8ID\u7684\u7c7b\u578b */
      department_id_type?: 'department_id' | 'open_department_id'
    }

    export interface UnbindDepartmentChatRequest {
      /** \u90e8\u95e8ID */
      department_id: string
    }

    export interface UnbindDepartmentChatQuery {
      /** \u6b64\u6b21\u8c03\u7528\u4e2d\u4f7f\u7528\u7684\u90e8\u95e8ID\u7684\u7c7b\u578b\uff0c\u9ed8\u8ba4\u4e3a"open_department_id" */
      department_id_type?: 'department_id' | 'open_department_id'
    }

    export interface GetQuery {
      /** \u6b64\u6b21\u8c03\u7528\u4e2d\u4f7f\u7528\u7684\u7528\u6237ID\u7684\u7c7b\u578b */
      user_id_type?: 'user_id' | 'union_id' | 'open_id'
      /**
       * \u6b64\u6b21\u8c03\u7528\u4e2d\u4f7f\u7528\u7684\u90e8\u95e8ID\u7684\u7c7b\u578b
       * \u4e0d\u540c ID \u7684\u8bf4\u660e [\u90e8\u95e8ID\u8bf4\u660e](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/department/field-overview#23857fe0)
       */
      department_id_type?: 'department_id' | 'open_department_id'
    }

    export interface GetResponse {
      department?: Lark.Department
    }

    export interface BatchQuery {
      /** \u67e5\u8be2\u7684\u90e8\u95e8ID\u5217\u8868\uff0c\u7c7b\u578b\u9700\u8981\u4e0edepartment_id_type\u5bf9\u5e94 */
      department_ids: string[]
      /** \u8bf4\u660e\u8bf7\u6c42\u4e2ddepartment_id_list\u53c2\u6570\u6240\u4f7f\u7528\u7684\u90e8\u95e8ID\u7c7b\u578b */
      department_id_type?: 'open_department_id' | 'department_id'
      /** \u6307\u5b9a\u8c03\u7528\u7ed3\u679c\u4e2d\u5305\u542b\u7528\u6237\uff08\u5982\u90e8\u95e8leader\uff09\u5173\u8054\u7684\u7528\u6237ID\u7c7b\u578b */
      user_id_type?: 'open_id' | 'union_id' | 'user_id'
    }

    export interface BatchResponse {
      /** \u67e5\u8be2\u5230\u7684\u90e8\u95e8\u4fe1\u606f\uff0c\u5176\u4e2d\u5f02\u5e38\u7684\u90e8\u95e8ID\u4e0d\u8fd4\u56de\u7ed3\u679c\u3002 */
      items?: Lark.Department[]
    }

    export interface ChildrenQuery extends Pagination {
      /** \u6b64\u6b21\u8c03\u7528\u4e2d\u4f7f\u7528\u7684\u7528\u6237ID\u7684\u7c7b\u578b */
      user_id_type?: 'user_id' | 'union_id' | 'open_id'
      /**
       * \u6b64\u6b21\u8c03\u7528\u4e2d\u4f7f\u7528\u7684\u90e8\u95e8ID\u7684\u7c7b\u578b
       * \u4e0d\u540c ID \u7684\u8bf4\u660e\u4e0edepartment_id\u7684\u83b7\u53d6\u65b9\u5f0f\u53c2\u89c1 [\u90e8\u95e8ID\u8bf4\u660e](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/department/field-overview#23857fe0)
       */
      department_id_type?: 'department_id' | 'open_department_id'
      /** \u662f\u5426\u9012\u5f52\u83b7\u53d6\u5b50\u90e8\u95e8 */
      fetch_child?: boolean
    }

    export interface ParentQuery extends Pagination {
      /** \u6b64\u6b21\u8c03\u7528\u4e2d\u4f7f\u7528\u7684\u7528\u6237ID\u7684\u7c7b\u578b */
      user_id_type?: 'user_id' | 'union_id' | 'open_id'
      /** \u6b64\u6b21\u8c03\u7528\u4e2d\u4f7f\u7528\u7684\u90e8\u95e8ID\u7684\u7c7b\u578b */
      department_id_type?: 'department_id' | 'open_department_id'
      /** \u90e8\u95e8ID */
      department_id: string
    }

    export interface SearchRequest {
      /** \u641c\u7d22\u5173\u952e\u8bcd\uff0c\u5339\u914d\u5b57\u6bb5\u4e3a\u90e8\u95e8\u540d\u79f0\uff08\u4e0d\u652f\u6301\u5339\u914d\u90e8\u95e8\u56fd\u9645\u5316\u540d\u79f0\uff09 */
      query: string
    }

    export interface SearchQuery extends Pagination {
      /** \u6b64\u6b21\u8c03\u7528\u4e2d\u4f7f\u7528\u7684\u7528\u6237ID\u7684\u7c7b\u578b */
      user_id_type?: 'user_id' | 'union_id' | 'open_id'
      /** \u6b64\u6b21\u8c03\u7528\u4e2d\u4f7f\u7528\u7684\u90e8\u95e8ID\u7684\u7c7b\u578b */
      department_id_type?: 'department_id' | 'open_department_id'
    }

    export interface DeleteQuery {
      /** \u6b64\u6b21\u8c03\u7528\u4e2d\u4f7f\u7528\u7684\u90e8\u95e8ID\u7684\u7c7b\u578b */
      department_id_type?: 'department_id' | 'open_department_id'
    }

    export interface ListQuery extends Pagination {
      /** \u6b64\u6b21\u8c03\u7528\u4e2d\u4f7f\u7528\u7684\u7528\u6237ID\u7684\u7c7b\u578b */
      user_id_type?: 'user_id' | 'union_id' | 'open_id'
      /** \u6b64\u6b21\u8c03\u7528\u4e2d\u4f7f\u7528\u7684\u90e8\u95e8ID\u7684\u7c7b\u578b */
      department_id_type?: 'department_id' | 'open_department_id'
      /** \u7236\u90e8\u95e8\u7684ID\uff0c\u586b\u4e0a\u83b7\u53d6\u90e8\u95e8\u4e0b\u6240\u6709\u5b50\u90e8\u95e8\uff0c\u6b64\u5904\u586b\u5199\u7684 ID \u5fc5\u987b\u662f department_id_type \u6307\u5b9a\u7684 ID\u3002 */
      parent_department_id?: string
      /** \u662f\u5426\u9012\u5f52\u83b7\u53d6\u5b50\u90e8\u95e8 */
      fetch_child?: boolean
    }
  }

  export namespace Unit {
    export interface Methods {
      /**
       * \u521b\u5efa\u5355\u4f4d
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/unit/create
       */
      create(body: CreateRequest): Promise<CreateResponse>
      /**
       * \u4fee\u6539\u5355\u4f4d\u4fe1\u606f
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/unit/patch
       */
      patch(unit_id: string, body: PatchRequest): Promise<void>
      /**
       * \u5efa\u7acb\u90e8\u95e8\u4e0e\u5355\u4f4d\u7684\u7ed1\u5b9a\u5173\u7cfb
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/unit/bind_department
       */
      bindDepartment(body: BindDepartmentRequest): Promise<void>
      /**
       * \u89e3\u9664\u90e8\u95e8\u4e0e\u5355\u4f4d\u7684\u7ed1\u5b9a\u5173\u7cfb
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/unit/unbind_department
       */
      unbindDepartment(body: UnbindDepartmentRequest): Promise<void>
      /**
       * \u83b7\u53d6\u5355\u4f4d\u7ed1\u5b9a\u7684\u90e8\u95e8\u5217\u8868
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/unit/list_department
       */
      listDepartment(query?: ListDepartmentQuery): Paginated<Lark.UnitDepartment, 'departmentlist'>
      /**
       * \u83b7\u53d6\u5355\u4f4d\u4fe1\u606f
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/unit/get
       */
      get(unit_id: string): Promise<GetResponse>
      /**
       * \u83b7\u53d6\u5355\u4f4d\u5217\u8868
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/unit/list
       */
      list(query?: Pagination): Paginated<Lark.Unit, 'unitlist'>
      /**
       * \u5220\u9664\u5355\u4f4d
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/unit/delete
       */
      delete(unit_id: string): Promise<void>
    }

    export interface CreateRequest {
      /** \u5355\u4f4d\u81ea\u5b9a\u4e49ID\u3002\u4e0d\u5e26\u9ed8\u8ba4\u81ea\u52a8\u751f\u6210\u30021-64\u5b57\u8282\u8303\u56f4\u5927\u5c0f\uff0c\u9700\u4e3a\u6570\u5b57\u5b57\u6bcd */
      unit_id?: string
      /** \u5355\u4f4d\u7684\u540d\u5b57\uff0c\u957f\u5ea6\u8303\u56f4\u4e3a1-100\u4e2a\u5b57 */
      name: string
      /** \u5355\u4f4d\u7c7b\u578b\uff0c\u957f\u5ea6\u8303\u56f4\u4e3a1-100\u4e2a\u5b57\uff0c\u521b\u5efa\u540e\u4e0d\u53ef\u4fee\u6539 */
      unit_type: string
    }

    export interface CreateResponse {
      /** \u5355\u4f4d\u7684\u81ea\u5b9a\u4e49ID */
      unit_id: string
    }

    export interface PatchRequest {
      /** \u5355\u4f4d\u7684\u540d\u5b57 */
      name?: string
    }

    export interface BindDepartmentRequest {
      /** \u5355\u4f4dID */
      unit_id: string
      /** \u5355\u4f4d\u5173\u8054\u7684\u90e8\u95e8ID */
      department_id: string
      /** \u6b64\u6b21\u8c03\u7528\u4e2d\u4f7f\u7528\u7684\u90e8\u95e8ID\u7684\u7c7b\u578b */
      department_id_type?: 'department_id' | 'open_department_id'
    }

    export interface UnbindDepartmentRequest {
      /** \u5355\u4f4dID */
      unit_id: string
      /** \u9884\u89e3\u9664\u5173\u8054\u7684\u90e8\u95e8ID */
      department_id: string
      /** \u6b64\u6b21\u8c03\u7528\u4e2d\u4f7f\u7528\u7684\u90e8\u95e8ID\u7684\u7c7b\u578b */
      department_id_type?: 'department_id' | 'open_department_id'
    }

    export interface ListDepartmentQuery extends Pagination {
      /** \u5355\u4f4dID */
      unit_id: string
      /** \u6b64\u6b21\u8c03\u7528\u4e2d\u9884\u83b7\u53d6\u7684\u90e8\u95e8ID\u7684\u7c7b\u578b */
      department_id_type?: 'department_id' | 'open_department_id'
    }

    export interface GetResponse {
      /** \u5355\u4f4d\u4fe1\u606f */
      unit: Lark.Unit
    }
  }

  export namespace FunctionalRole {
    export interface Methods {
      member: Member.Methods
      /**
       * \u521b\u5efa\u89d2\u8272
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/functional_role/create
       */
      create(body: CreateRequest): Promise<CreateResponse>
      /**
       * \u4fee\u6539\u89d2\u8272\u540d\u79f0
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/functional_role/update
       */
      update(role_id: string, body: UpdateRequest): Promise<void>
      /**
       * \u5220\u9664\u89d2\u8272
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/functional_role/delete
       */
      delete(role_id: string): Promise<void>
    }

    export interface CreateRequest {
      /** \u89d2\u8272\u540d\u79f0\uff0c\u5728\u5355\u79df\u6237\u4e0b\u552f\u4e00 */
      role_name: string
    }

    export interface CreateResponse {
      /** \u89d2\u8272ID\uff0c\u5728\u5355\u79df\u6237\u4e0b\u552f\u4e00 */
      role_id: string
    }

    export interface UpdateRequest {
      /** \u4fee\u6539\u7684\u89d2\u8272\u540d\u79f0\uff0c\u5728\u5355\u79df\u6237\u4e0b\u552f\u4e00 */
      role_name: string
    }

    export namespace Member {
      export interface Methods {
        /**
         * \u6279\u91cf\u6dfb\u52a0\u89d2\u8272\u6210\u5458
         * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/functional_role-member/batch_create
         */
        batchCreate(role_id: string, body: BatchCreateRequest, query?: BatchCreateQuery): Promise<BatchCreateResponse>
        /**
         * \u6279\u91cf\u8bbe\u7f6e\u89d2\u8272\u6210\u5458\u7ba1\u7406\u8303\u56f4
         * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/functional_role-member/scopes
         */
        scopes(role_id: string, body: ScopesRequest, query?: ScopesQuery): Promise<ScopesResponse>
        /**
         * \u67e5\u8be2\u89d2\u8272\u4e0b\u67d0\u4e2a\u6210\u5458\u7684\u7ba1\u7406\u8303\u56f4
         * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/functional_role-member/get
         */
        get(role_id: string, member_id: string, query?: GetQuery): Promise<GetResponse>
        /**
         * \u67e5\u8be2\u89d2\u8272\u4e0b\u7684\u6240\u6709\u6210\u5458\u4fe1\u606f
         * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/functional_role-member/list
         */
        list(role_id: string, query?: ListQuery): Paginated<Lark.FunctionalRoleMember, 'members'>
        /**
         * \u5220\u9664\u89d2\u8272\u4e0b\u7684\u6210\u5458
         * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/functional_role-member/batch_delete
         */
        batchDelete(role_id: string, body: BatchDeleteRequest, query?: BatchDeleteQuery): Promise<BatchDeleteResponse>
      }

      export interface BatchCreateRequest {
        /** \u89d2\u8272\u6dfb\u52a0\u7684\u89d2\u8272\u6210\u5458\u5217\u8868\uff08\u4e00\u6279\u7528\u6237\u7684UserID\u5217\u8868) */
        members: string[]
      }

      export interface BatchCreateQuery {
        /** \u6210\u5458ID\u7c7b\u578b */
        user_id_type?: 'open_id' | 'union_id' | 'user_id'
      }

      export interface BatchCreateResponse {
        /** \u6279\u91cf\u65b0\u589e\u89d2\u8272\u6210\u5458\u7ed3\u679c\u96c6 */
        results?: Lark.FunctionalRoleMemberResult[]
      }

      export interface ScopesRequest {
        /** \u89d2\u8272\u4fee\u6539\u7684\u89d2\u8272\u6210\u5458\u5217\u8868\uff08\u4e00\u6279\u7528\u6237\u7684UserID\u5217\u8868) */
        members: string[]
        /** \u89d2\u8272\u5185\u7528\u6237\u7684\u7ba1\u7406\u8303\u56f4 */
        departments: string[]
      }

      export interface ScopesQuery {
        /** \u7528\u6237 ID \u7c7b\u578b */
        user_id_type?: 'open_id' | 'union_id' | 'user_id'
        /** \u6b64\u6b21\u8c03\u7528\u4e2d\u4f7f\u7528\u7684\u90e8\u95e8ID\u7684\u7c7b\u578b */
        department_id_type?: 'department_id' | 'open_department_id'
      }

      export interface ScopesResponse {
        /** \u6279\u91cf\u66f4\u65b0\u89d2\u8272\u6210\u5458\u7ba1\u7406\u8303\u56f4\u7ed3\u679c\u96c6 */
        results?: Lark.FunctionalRoleMemberResult[]
      }

      export interface GetQuery {
        /** \u7528\u6237 ID \u7c7b\u578b */
        user_id_type?: 'open_id' | 'union_id' | 'user_id'
        /** \u6b64\u6b21\u8c03\u7528\u4e2d\u4f7f\u7528\u7684\u90e8\u95e8ID\u7684\u7c7b\u578b */
        department_id_type?: 'department_id' | 'open_department_id'
      }

      export interface GetResponse {
        /** \u6210\u5458\u7684\u7ba1\u7406\u8303\u56f4 */
        member?: Lark.FunctionalRoleMember
      }

      export interface ListQuery extends Pagination {
        /** \u7528\u6237 ID \u7c7b\u578b */
        user_id_type?: 'open_id' | 'union_id' | 'user_id'
        /** \u6b64\u6b21\u8c03\u7528\u4e2d\u4f7f\u7528\u7684\u90e8\u95e8ID\u7684\u7c7b\u578b */
        department_id_type?: 'department_id' | 'open_department_id'
      }

      export interface BatchDeleteRequest {
        /** \u89d2\u8272\u5220\u9664\u7684\u89d2\u8272\u6210\u5458\u5217\u8868\uff08\u4e00\u6279\u7528\u6237\u7684UserID\u5217\u8868) */
        members?: string[]
      }

      export interface BatchDeleteQuery {
        /** \u6210\u5458ID\u7c7b\u578b */
        user_id_type?: 'open_id' | 'union_id' | 'user_id'
      }

      export interface BatchDeleteResponse {
        /** \u6279\u91cf\u65b0\u589e\u89d2\u8272\u6210\u5458\u7ed3\u679c\u96c6 */
        result?: Lark.FunctionalRoleMemberResult[]
      }
    }
  }

  export namespace JobLevel {
    export interface Methods {
      /**
       * \u521b\u5efa\u804c\u7ea7
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/job_level/create
       */
      create(body: CreateRequest): Promise<CreateResponse>
      /**
       * \u66f4\u65b0\u804c\u7ea7
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/job_level/update
       */
      update(job_level_id: string, body: UpdateRequest): Promise<UpdateResponse>
      /**
       * \u83b7\u53d6\u5355\u4e2a\u804c\u7ea7\u4fe1\u606f
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/job_level/get
       */
      get(job_level_id: string): Promise<GetResponse>
      /**
       * \u83b7\u53d6\u79df\u6237\u804c\u7ea7\u5217\u8868
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/job_level/list
       */
      list(query?: ListQuery): Paginated<Lark.JobLevel>
      /**
       * \u5220\u9664\u804c\u7ea7
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/job_level/delete
       */
      delete(job_level_id: string): Promise<void>
    }

    export interface CreateRequest {
      /** \u804c\u7ea7\u540d\u79f0 */
      name: string
      /** \u804c\u7ea7\u63cf\u8ff0 */
      description?: string
      /** \u804c\u7ea7\u7684\u6392\u5e8f\uff0c\u53ef\u586b\u5165\u81ea\u7136\u6570100-100000\u7684\u6570\u503c\uff0c\u7cfb\u7edf\u6309\u7167\u6570\u503c\u5927\u5c0f\u4ece\u5c0f\u5230\u5927\u6392\u5e8f\u3002\u4e0d\u586b\u5199\u8be5\u5b57\u6bb5\u65f6\uff0c\u9ed8\u8ba4\u65b0\u589e\u6392\u5e8f\u5728\u5f53\u524d\u804c\u7ea7\u5217\u8868\u4e2d\u6700\u540e\u4f4d\uff08\u6700\u5927\u503c\uff09 */
      order?: number
      /** \u662f\u5426\u542f\u7528 */
      status: boolean
      /** \u591a\u8bed\u8a00\u540d\u79f0 */
      i18n_name?: Lark.I18nContent[]
      /** \u591a\u8bed\u8a00\u63cf\u8ff0 */
      i18n_description?: Lark.I18nContent[]
    }

    export interface CreateResponse {
      /** \u804c\u7ea7\u4fe1\u606f */
      job_level?: Lark.JobLevel
    }

    export interface UpdateRequest {
      /** \u804c\u7ea7\u540d\u79f0 */
      name?: string
      /** \u804c\u7ea7\u63cf\u8ff0 */
      description?: string
      /** \u804c\u7ea7\u7684\u6392\u5e8f\uff0c\u53ef\u586b\u5165\u81ea\u7136\u6570100-100000\u7684\u6570\u503c\uff0c\u7cfb\u7edf\u6309\u7167\u6570\u503c\u5927\u5c0f\u4ece\u5c0f\u5230\u5927\u6392\u5e8f\u3002\u4e0d\u586b\u5199\u8be5\u5b57\u6bb5\u65f6\uff0c\u9ed8\u8ba4\u65b0\u589e\u6392\u5e8f\u5728\u5f53\u524d\u804c\u7ea7\u5217\u8868\u4e2d\u6700\u540e\u4f4d\uff08\u6700\u5927\u503c\uff09 */
      order?: number
      /** \u662f\u5426\u542f\u7528 */
      status?: boolean
      /** \u591a\u8bed\u8a00\u540d\u79f0 */
      i18n_name?: Lark.I18nContent[]
      /** \u591a\u8bed\u8a00\u63cf\u8ff0 */
      i18n_description?: Lark.I18nContent[]
    }

    export interface UpdateResponse {
      /** \u804c\u7ea7\u4fe1\u606f */
      job_level?: Lark.JobLevel
    }

    export interface GetResponse {
      /** \u804c\u7ea7\u4fe1\u606f */
      job_level?: Lark.JobLevel
    }

    export interface ListQuery extends Pagination {
      /** \u4f20\u5165\u8be5\u5b57\u6bb5\u65f6\uff0c\u53ef\u67e5\u8be2\u6307\u5b9a\u804c\u7ea7\u540d\u79f0\u5bf9\u5e94\u7684\u804c\u7ea7\u4fe1\u606f\u3002 */
      name?: string
    }
  }

  export namespace JobFamily {
    export interface Methods {
      /**
       * \u521b\u5efa\u5e8f\u5217
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/job_family/create
       */
      create(body: CreateRequest): Promise<CreateResponse>
      /**
       * \u66f4\u65b0\u5e8f\u5217
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/job_family/update
       */
      update(job_family_id: string, body: UpdateRequest): Promise<UpdateResponse>
      /**
       * \u83b7\u53d6\u5355\u4e2a\u5e8f\u5217\u4fe1\u606f
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/job_family/get
       */
      get(job_family_id: string): Promise<GetResponse>
      /**
       * \u83b7\u53d6\u79df\u6237\u5e8f\u5217\u5217\u8868
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/job_family/list
       */
      list(query?: ListQuery): Paginated<Lark.JobFamily>
      /**
       * \u5220\u9664\u5e8f\u5217
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/job_family/delete
       */
      delete(job_family_id: string): Promise<void>
    }

    export interface CreateRequest {
      /** \u5e8f\u5217\u540d\u79f0\u30021-100\u5b57\u7b26\uff0c\u652f\u6301\u4e2d\u3001\u82f1\u6587\u53ca\u7b26\u53f7 */
      name: string
      /** \u5e8f\u5217\u63cf\u8ff0\uff0c\u63cf\u8ff0\u5e8f\u5217\u8be6\u60c5\u4fe1\u606f */
      description?: string
      /** \u4e0a\u7ea7\u5e8f\u5217ID\u3002\u9700\u662f\u8be5\u79df\u6237\u7684\u5e8f\u5217ID\u5217\u8868\u4e2d\u7684\u503c\uff0c\u5bf9\u5e94\u552f\u4e00\u7684\u5e8f\u5217\u540d\u79f0\u3002 */
      parent_job_family_id?: string
      /** \u662f\u5426\u542f\u7528 */
      status: boolean
      /** \u591a\u8bed\u8a00\u5e8f\u5217\u540d\u79f0 */
      i18n_name?: Lark.I18nContent[]
      /** \u591a\u8bed\u8a00\u63cf\u8ff0 */
      i18n_description?: Lark.I18nContent[]
    }

    export interface CreateResponse {
      /** \u5e8f\u5217\u4fe1\u606f */
      job_family?: Lark.JobFamily
    }

    export interface UpdateRequest {
      /** \u5e8f\u5217\u540d\u79f0\u30021-100\u5b57\u7b26\uff0c\u652f\u6301\u4e2d\u3001\u82f1\u6587\u53ca\u7b26\u53f7 */
      name?: string
      /** \u5e8f\u5217\u63cf\u8ff0\uff0c\u63cf\u8ff0\u5e8f\u5217\u8be6\u60c5\u4fe1\u606f */
      description?: string
      /** \u4e0a\u7ea7\u5e8f\u5217ID\u3002\u9700\u662f\u8be5\u79df\u6237\u7684\u5e8f\u5217ID\u5217\u8868\u4e2d\u7684\u503c\uff0c\u5bf9\u5e94\u552f\u4e00\u7684\u5e8f\u5217\u540d\u79f0\u3002 */
      parent_job_family_id?: string
      /** \u662f\u5426\u542f\u7528 */
      status?: boolean
      /** \u591a\u8bed\u8a00\u5e8f\u5217\u540d\u79f0 */
      i18n_name?: Lark.I18nContent[]
      /** \u591a\u8bed\u8a00\u63cf\u8ff0 */
      i18n_description?: Lark.I18nContent[]
    }

    export interface UpdateResponse {
      /** \u66f4\u65b0\u540e\u7684\u5e8f\u5217\u4fe1\u606f */
      job_family?: Lark.JobFamily
    }

    export interface GetResponse {
      /** \u5e8f\u5217\u4fe1\u606f */
      job_family?: Lark.JobFamily
    }

    export interface ListQuery extends Pagination {
      /** \u5e8f\u5217\u540d\u79f0,\u4f20\u5165\u8be5\u5b57\u6bb5\u65f6\uff0c\u53ef\u67e5\u8be2\u6307\u5b9a\u5e8f\u5217\u540d\u79f0\u5bf9\u5e94\u7684\u5e8f\u5217\u4fe1\u606f */
      name?: string
    }
  }

  export namespace JobTitle {
    export interface Methods {
      /**
       * \u83b7\u53d6\u5355\u4e2a\u804c\u52a1\u4fe1\u606f
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/job_title/get
       */
      get(job_title_id: string): Promise<GetResponse>
      /**
       * \u83b7\u53d6\u79df\u6237\u804c\u52a1\u5217\u8868
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/job_title/list
       */
      list(query?: Pagination): Paginated<Lark.JobTitle>
    }

    export interface GetResponse {
      /** \u804c\u52a1\u4fe1\u606f */
      job_title?: Lark.JobTitle
    }
  }

  export namespace WorkCity {
    export interface Methods {
      /**
       * \u83b7\u53d6\u5355\u4e2a\u5de5\u4f5c\u57ce\u5e02\u4fe1\u606f
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/work_city/get
       */
      get(work_city_id: string): Promise<GetResponse>
      /**
       * \u83b7\u53d6\u79df\u6237\u5de5\u4f5c\u57ce\u5e02\u5217\u8868
       * @see https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/work_city/list
       */
      list(query?: Pagination): Paginated<Lark.WorkCity>
    }

    export interface GetResponse {
      /** \u5de5\u4f5c\u57ce\u5e02\u4fe1\u606f */
      work_city?: Lark.WorkCity
    }
  }
}

Internal.define({
  '/contact/v3/scopes': {
    GET: 'contact.scope.list',
  },
  '/contact/v3/users': {
    POST: 'contact.user.create',
    GET: { name: 'contact.user.list', pagination: { argIndex: 0 } },
  },
  '/contact/v3/users/{user_id}': {
    PATCH: 'contact.user.patch',
    GET: 'contact.user.get',
    DELETE: 'contact.user.delete',
    PUT: 'contact.user.update',
  },
  '/contact/v3/users/{user_id}/update_user_id': {
    PATCH: 'contact.user.updateUserId',
  },
  '/contact/v3/users/batch': {
    GET: 'contact.user.batch',
  },
  '/contact/v3/users/find_by_department': {
    GET: { name: 'contact.user.findByDepartment', pagination: { argIndex: 0 } },
  },
  '/contact/v3/users/batch_get_id': {
    POST: 'contact.user.batchGetId',
  },
  '/contact/v3/users/{user_id}/resurrect': {
    POST: 'contact.user.resurrect',
  },
  '/contact/v3/group': {
    POST: 'contact.group.create',
  },
  '/contact/v3/group/{group_id}': {
    PATCH: 'contact.group.patch',
    GET: 'contact.group.get',
    DELETE: 'contact.group.delete',
  },
  '/contact/v3/group/simplelist': {
    GET: { name: 'contact.group.simplelist', pagination: { argIndex: 0, itemsKey: 'grouplist' } },
  },
  '/contact/v3/group/member_belong': {
    GET: { name: 'contact.group.memberBelong', pagination: { argIndex: 0, itemsKey: 'group_list' } },
  },
  '/contact/v3/custom_attrs': {
    GET: { name: 'contact.customAttr.list', pagination: { argIndex: 0 } },
  },
  '/contact/v3/employee_type_enums': {
    POST: 'contact.employeeTypeEnum.create',
    GET: { name: 'contact.employeeTypeEnum.list', pagination: { argIndex: 0 } },
  },
  '/contact/v3/employee_type_enums/{enum_id}': {
    PUT: 'contact.employeeTypeEnum.update',
    DELETE: 'contact.employeeTypeEnum.delete',
  },
  '/contact/v3/departments': {
    POST: 'contact.department.create',
    GET: { name: 'contact.department.list', pagination: { argIndex: 0 } },
  },
  '/contact/v3/departments/{department_id}': {
    PATCH: 'contact.department.patch',
    PUT: 'contact.department.update',
    GET: 'contact.department.get',
    DELETE: 'contact.department.delete',
  },
  '/contact/v3/departments/{department_id}/update_department_id': {
    PATCH: 'contact.department.updateDepartmentId',
  },
  '/contact/v3/departments/unbind_department_chat': {
    POST: 'contact.department.unbindDepartmentChat',
  },
  '/contact/v3/departments/batch': {
    GET: 'contact.department.batch',
  },
  '/contact/v3/departments/{department_id}/children': {
    GET: { name: 'contact.department.children', pagination: { argIndex: 1 } },
  },
  '/contact/v3/departments/parent': {
    GET: { name: 'contact.department.parent', pagination: { argIndex: 0 } },
  },
  '/contact/v3/departments/search': {
    POST: { name: 'contact.department.search', pagination: { argIndex: 1 } },
  },
  '/contact/v3/unit': {
    POST: 'contact.unit.create',
    GET: { name: 'contact.unit.list', pagination: { argIndex: 0, itemsKey: 'unitlist' } },
  },
  '/contact/v3/unit/{unit_id}': {
    PATCH: 'contact.unit.patch',
    GET: 'contact.unit.get',
    DELETE: 'contact.unit.delete',
  },
  '/contact/v3/unit/bind_department': {
    POST: 'contact.unit.bindDepartment',
  },
  '/contact/v3/unit/unbind_department': {
    POST: 'contact.unit.unbindDepartment',
  },
  '/contact/v3/unit/list_department': {
    GET: { name: 'contact.unit.listDepartment', pagination: { argIndex: 0, itemsKey: 'departmentlist' } },
  },
  '/contact/v3/group/{group_id}/member/add': {
    POST: 'contact.group.member.add',
  },
  '/contact/v3/group/{group_id}/member/batch_add': {
    POST: 'contact.group.member.batchAdd',
  },
  '/contact/v3/group/{group_id}/member/simplelist': {
    GET: { name: 'contact.group.member.simplelist', pagination: { argIndex: 1, itemsKey: 'memberlist' } },
  },
  '/contact/v3/group/{group_id}/member/remove': {
    POST: 'contact.group.member.remove',
  },
  '/contact/v3/group/{group_id}/member/batch_remove': {
    POST: 'contact.group.member.batchRemove',
  },
  '/contact/v3/functional_roles': {
    POST: 'contact.functionalRole.create',
  },
  '/contact/v3/functional_roles/{role_id}': {
    PUT: 'contact.functionalRole.update',
    DELETE: 'contact.functionalRole.delete',
  },
  '/contact/v3/functional_roles/{role_id}/members/batch_create': {
    POST: 'contact.functionalRole.member.batchCreate',
  },
  '/contact/v3/functional_roles/{role_id}/members/scopes': {
    PATCH: 'contact.functionalRole.member.scopes',
  },
  '/contact/v3/functional_roles/{role_id}/members/{member_id}': {
    GET: 'contact.functionalRole.member.get',
  },
  '/contact/v3/functional_roles/{role_id}/members': {
    GET: { name: 'contact.functionalRole.member.list', pagination: { argIndex: 1, itemsKey: 'members' } },
  },
  '/contact/v3/functional_roles/{role_id}/members/batch_delete': {
    PATCH: 'contact.functionalRole.member.batchDelete',
  },
  '/contact/v3/job_levels': {
    POST: 'contact.jobLevel.create',
    GET: { name: 'contact.jobLevel.list', pagination: { argIndex: 0 } },
  },
  '/contact/v3/job_levels/{job_level_id}': {
    PUT: 'contact.jobLevel.update',
    GET: 'contact.jobLevel.get',
    DELETE: 'contact.jobLevel.delete',
  },
  '/contact/v3/job_families': {
    POST: 'contact.jobFamily.create',
    GET: { name: 'contact.jobFamily.list', pagination: { argIndex: 0 } },
  },
  '/contact/v3/job_families/{job_family_id}': {
    PUT: 'contact.jobFamily.update',
    GET: 'contact.jobFamily.get',
    DELETE: 'contact.jobFamily.delete',
  },
  '/contact/v3/job_titles/{job_title_id}': {
    GET: 'contact.jobTitle.get',
  },
  '/contact/v3/job_titles': {
    GET: { name: 'contact.jobTitle.list', pagination: { argIndex: 0 } },
  },
  '/contact/v3/work_cities/{work_city_id}': {
    GET: 'contact.workCity.get',
  },
  '/contact/v3/work_cities': {
    GET: { name: 'contact.workCity.list', pagination: { argIndex: 0 } },
  },
})
