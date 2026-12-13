import Image from "next/image";
import Link from "next/link";

import ledger from "@/components/brand/ledger.webp";
import { FilingLinks } from "@/components/legal/filing-links";

import { COMPANY, FAQ, NAV_LINKS, START_STEPS } from "./content";
import { ProductDemo } from "./demo/product-demo";
import {
  AiSparkIcon,
  ArrowRightOutlined,
  TableOutlined,
} from "./landing-icons";
import { LandingNav } from "./landing-nav";
import { LogoMark } from "./logo-mark";
import { RecordJourney } from "./record-journey";
import { OPPORTUNITIES } from "./demo/demo-data";
import { formatDashboardValue } from "@/features/dashboard/dashboard-value-format";
import { WorkspacePreview } from "./workspace-preview";
import styles from "./landing.module.css";

const customer = OPPORTUNITIES[0];

const aiJobs = [
  [
    "配置业务",
    ["描述需求，生成表和字段", "builder"],
    ["对照 Excel 表头", "import"],
    ["一句话筛选商机", "writing"],
  ],
  [
    "跟进客户",
    ["查询今天的待办", "ai"],
    ["整理客户沟通", "ai-draft"],
    ["确认下次跟进", "ai-proposal"],
  ],
  [
    "安排工作",
    ["查看今日建议", "daily"],
    ["起草微信话术", "writing"],
    ["按跟进记录写日报", "daily"],
  ],
] as const;

export function LandingPage() {
  return (
    <div className={styles.page} id="top">
      <a href="#main" className={styles.skip}>
        跳到正文
      </a>
      <LandingNav />
      <main id="main">
        <div className={styles.hero}>
          <div className={`${styles.container} ${styles.spread}`}>
            <header className={styles.intro}>
              <span className={styles.kicker}>
                <span />
                可配置的客户管理平台
              </span>
              <h1>
                从一张表开始
                <br />
                <span>搭建你的 CRM</span>
              </h1>
              <p>
                从 Excel 导入客户，按团队需要设置字段和权限。
                <span>用 AI 整理沟通，跟进、审批、签约都有记录。</span>
              </p>
              <div className={styles.actions}>
                <a href="#scenarios" className={styles.buttonPrimary}>
                  体验产品 <ArrowRightOutlined aria-hidden />
                </a>
                <a href="#try-ai" className={styles.buttonSecondary}>
                  <AiSparkIcon aria-hidden /> 试试 AI 助手
                </a>
              </div>
            </header>
            <div className={styles.illustration}>
              <Image
                src={ledger}
                width={1254}
                height={1254}
                alt=""
                className={styles.ledger}
                unoptimized
                fetchPriority="high"
                loading="eager"
              />
              <a className={styles.quote} href="#try-workflow">
                <span>
                  <TableOutlined aria-hidden /> {customer.customer} ·{" "}
                  {customer.item} <ArrowRightOutlined aria-hidden />
                </span>
                <strong>
                  {formatDashboardValue(customer.amount, "MONEY")}
                </strong>
                <small>待审批</small>
              </a>
              <a
                aria-label="查看 AI 跟进建议，下周一 10:00 上门送样"
                className={styles.suggestion}
                href="#try-ai-proposal"
              >
                <span>
                  <AiSparkIcon aria-hidden /> AI 跟进建议{" "}
                  <ArrowRightOutlined aria-hidden />
                </span>
                <strong>下周一 10:00 上门送样</strong>
              </a>
            </div>
          </div>
        </div>
        <section
          id="scenarios"
          className={styles.scenarios}
          aria-labelledby="scenarios-title"
        >
          <div className={styles.container}>
            <header className={styles.heading}>
              <div>
                <h2 id="scenarios-title">亲手试试百杰 CRM</h2>
                <p>
                  12
                  个场景，无需登录。使用虚构公司的示例数据，操作只在本页生效。
                </p>
              </div>
              <div className={styles.shortcuts}>
                <a href="#try-design">
                  给商机加一列 <ArrowRightOutlined aria-hidden />
                </a>
                <a href="#try-team">
                  看团队进展 <ArrowRightOutlined aria-hidden />
                </a>
              </div>
            </header>
            <ProductDemo />
          </div>
        </section>
        <RecordJourney />
        <section
          id="intelligence"
          className={styles.section}
          aria-labelledby="ai-title"
        >
          <div className={`${styles.container} ${styles.split}`}>
            <header className={styles.aiTitle}>
              <span>
                <AiSparkIcon aria-hidden /> AI 助手
              </span>
              <h2 id="ai-title">
                从建表到日报
                <br />
                AI 能帮什么忙？
              </h2>
              <p>
                正式使用需公司按功能开通。AI
                按你的权限读取数据，跟进提议由你确认。这里用预设示例演示，不调用模型。
              </p>
              <a href="#try-ai">
                体验 AI 跟进示例 <ArrowRightOutlined aria-hidden />
              </a>
            </header>
            <div className={styles.jobList}>
              {aiJobs.map(([name, ...jobs]) => (
                <div key={name}>
                  <h3>{name}</h3>
                  {jobs.map(([action, id]) => (
                    <a key={action} href={"#try-" + id}>
                      {action}
                      <ArrowRightOutlined aria-hidden />
                    </a>
                  ))}
                </div>
              ))}
            </div>
          </div>
        </section>
        <div className={styles.gallery}>
          <div className={styles.container}>
            <WorkspacePreview />
          </div>
        </div>
        <section
          id="start"
          className={styles.start}
          aria-labelledby="start-title"
        >
          <div className={`${styles.container} ${styles.split}`}>
            <div>
              <h2 id="start-title">如何开通</h2>
              <p>
                已经收到邀请？
                <Link href="/login">
                  登录接受邀请 <ArrowRightOutlined aria-hidden />
                </Link>
              </p>
              <Link href="/register" className={styles.buttonPrimary}>
                创建账号 <ArrowRightOutlined aria-hidden />
              </Link>
            </div>
            <ol className={styles.steps}>
              {START_STEPS.map((step) => (
                <li key={step.title}>
                  <h3>{step.title}</h3>
                  <p>{step.detail}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>
        <section
          id="faq"
          className={styles.section}
          aria-labelledby="faq-title"
        >
          <div className={`${styles.container} ${styles.split}`}>
            <h2 id="faq-title">常见问题</h2>
            <div className={styles.faq}>
              {FAQ.map((item) => (
                <details key={item.q}>
                  <summary>{item.q}</summary>
                  <p>{item.a}</p>
                </details>
              ))}
            </div>
          </div>
        </section>
      </main>
      <footer className={styles.footer}>
        <div className={styles.container}>
          <div className={styles.footerTop}>
            <a
              href="#top"
              className={styles.brand}
              aria-label="百杰 CRM，回到顶部"
            >
              <LogoMark className={styles.brandMark} /> 百杰 CRM
            </a>
            <nav className={styles.footerNav} aria-label="页脚导航">
              {NAV_LINKS.map((link) => (
                <a key={link.href} href={link.href}>
                  {link.label}
                </a>
              ))}
              <Link href="/login">登录</Link>
              <Link href="/register">创建账号</Link>
            </nav>
          </div>
          <div className={styles.footerBottom}>
            <small>
              © {new Date().getFullYear()} {COMPANY}
            </small>
            <FilingLinks />
          </div>
        </div>
      </footer>
    </div>
  );
}
