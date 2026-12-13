/** Three businesses to start from, one click each. */
export const TABLE_BUILDER_EXAMPLES = [
  {
    label: "设备租赁",
    description:
      "我们做设备租赁，需要管理客户、合同、设备和回款。销售只能看自己负责的客户。",
  },
  {
    label: "培训机构",
    description:
      "我们是培训机构，需要管理学员、课程、报名和缴费。课程顾问只能看自己跟进的学员。",
  },
  {
    label: "装修工程",
    description:
      "我们做装修工程，需要管理客户、项目、施工进度和收款。项目经理可以查看全部项目，只改自己负责的。",
  },
] as const;
