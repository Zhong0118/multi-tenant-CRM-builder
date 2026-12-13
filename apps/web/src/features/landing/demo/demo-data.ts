/* One fictional company, 禾木办公家具 (an office-furniture dealer), shared by
   every demo scenario so the workflows read as one business. Nothing here is
   real and nothing leaves the browser. */

export const DEMO_COMPANY = "禾木办公家具";

export type Role = "admin" | "staff";

export interface Viewer {
  name: string;
  role: Role;
}

export const ADMIN: Viewer = { name: "林岚", role: "admin" };
export const STAFF: Viewer = { name: "周航", role: "staff" };

export const COLLEAGUES = ["周航", "唐悦"] as const;

export interface Task {
  id: number;
  what: string;
  record: string;
  when: string;
  bucket: "today" | "overdue" | "week";
  done?: boolean;
  tomorrow?: boolean;
}

export type NewTask = Omit<Task, "id" | "done">;

export const INITIAL_TASKS: Task[] = [
  {
    id: 1,
    what: "补发合同盖章页",
    record: "滨江职业学校",
    when: "逾期 2 天",
    bucket: "overdue",
  },
  {
    id: 2,
    what: "确认报价单",
    record: "南湖实验学校",
    when: "16:00",
    bucket: "today",
  },
  {
    id: 3,
    what: "回访样品意见",
    record: "城东社区医院",
    when: "17:30",
    bucket: "today",
  },
  {
    id: 4,
    what: "上门量尺",
    record: "启明设计事务所",
    when: "周五 10:00",
    bucket: "week",
  },
];

export interface Lead {
  name: string;
  contact: string;
  source: string;
}

/* Already in the 客户 table's lead pool before the import. */
export const POOL_LEADS: Lead[] = [
  { name: "南湖实验学校", contact: "王老师", source: "官网表单" },
  { name: "城东社区医院", contact: "刘主任", source: "转介绍" },
];

/* The spreadsheet the admin imports in the first scenario. Row 3 is missing
   its required name until the visitor fills it in. */
export const IMPORT_ROWS: Lead[] = [
  { name: "启明设计事务所", contact: "陈总", source: "展会" },
  { name: "青禾幼儿园", contact: "孙园长", source: "电话咨询" },
  { name: "", contact: "赵经理", source: "展会" },
];

export const IMPORT_FIX = "北岸物业服务中心";

export const IMPORTED_LEADS: Lead[] = IMPORT_ROWS.map((row) =>
  row.name ? row : { ...row, name: IMPORT_FIX },
);

/* The demo closes on Friday, 26 June 2026. All six visible opportunities
   have an expected close date in June. Never use the visitor's clock. */
export const OPPORTUNITIES = [
  {
    day: 26,
    customer: "南湖实验学校",
    item: "教室桌椅",
    owner: "周航",
    amount: 16800,
  },
  {
    day: 26,
    customer: "城东社区医院",
    item: "候诊椅",
    owner: "唐悦",
    amount: 8200,
  },
  {
    day: 24,
    customer: "滨江职业学校",
    item: "阅览室改造",
    owner: "唐悦",
    amount: 34600,
  },
  {
    day: 22,
    customer: "启明设计事务所",
    item: "会议桌",
    owner: "周航",
    amount: 18000,
  },
  {
    day: 19,
    customer: "北岸物业服务中心",
    item: "办公区改造",
    owner: "唐悦",
    amount: 52400,
  },
  {
    day: 8,
    customer: "青禾幼儿园",
    item: "储物柜",
    owner: "周航",
    amount: 6000,
  },
];
