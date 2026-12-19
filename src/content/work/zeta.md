---
company: "Zeta (DirectI)"
role: "Software Engineer"
dateStart: "7 Jan 2021"
dateEnd: "30 Sept 2024"
---

Zeta is a fintech company. It was my first job, right out of college. I spent 3 years 9 months here. I started in DevOps, moved to data engineering, and spent the last year and a half as a backend developer on the data platform team.

When I joined, I had only written C++ for [competitive programming](https://www.stopstalk.com/user/profile/bhupixb). No backend, no frontend, no DevOps. I had not even used Git. In my first few weeks, my mentor asked me to raise a PR. I googled "PR" and got *Public Relations*. 😅 A teammate told me he meant a pull request, and that was the day I set up Git.

#### Flink as a Service (Mar 2023 – Sep 2024)

This was my first backend role, and the best project I worked on at Zeta.

We built a platform to run batch and stream processing jobs for teams across the company. A user writes a YAML spec instead of code, for things like:

- enriching or transforming records (a record can be a Kafka event, a line in a file, or a database row)
- calling an HTTP API for each record
- moving data from a source to a sink

For anything more complex, teams could extend our Java library and write their own operators.

The platform had three parts:

1. **A Java library on top of Flink.** It turned the YAML spec into a Flink job, and came with ready-made source and sink connectors, transformations, HTTP operators, custom metrics, error logging, and per-record processing stats (using Flink's side outputs).
2. **The control plane.** I wrote most of it, in Java and Spring Boot. It takes a job spec, submits the job, tracks and reconciles running jobs, and does the post-processing when a job finishes.
3. **Self-hosted Flink on Kubernetes**, using the Flink Kubernetes Operator. I ran this myself, and my DevOps background helped a lot. We also ran Trino to compute record processing stats for users.

We load tested it to show other teams it could handle their scale:

- A batch job made about **200 million HTTP calls** (around 100 ms each) in **28 minutes**, with 15 Task Manager pods. It later became part of a larger project, which AWS wrote about in [this case study](https://aws.amazon.com/solutions/case-studies/zeta-amazon-eks/).
- We generated and uploaded **40 million credit card statement PDFs** to S3 in **5 minutes**. The count was not the hard part. The time was. We had to tune both the Flink cluster and the S3 side to get past S3's [request rate limits](https://xebia.com/blog/optimizing-performance-of-amazon-s3/).

What I learned: building a platform for other developers is a different job from building features. The API and spec had to be easy to use and easy to extend later. Connectors had to be configurable, because every team needed something slightly different. Good docs mattered as much as the code. We also had to convince teams to move off their existing setup, which meant showing them that monitoring, scaling and maintenance came built in.

#### Flink and Airflow (Mar 2022 – Mar 2023)

I ran the infra for a Flink library used for batch processing: upgrading Flink and Airflow, moving deployments to the Flink Kubernetes Operator, writing Helm charts for new clusters, and building Grafana dashboards. Once the setup was standard, the work was mostly upkeep. I wanted to write more code, so I asked my manager to move me to backend.

#### Internal database portal (Jul 2021 – Feb 2022)

My first frontend project. I had never written HTML or CSS before, not even in college. I built an internal website, from an empty page, where developers could access and monitor their Postgres databases in one place: passwordless login to the database, [pgweb](https://github.com/sosedoff/pgweb) to run queries, and [pgbadger](https://github.com/darold/pgbadger) for slow query reports. It used Vue.js, TypeScript, SCSS and Buefy, with Google login.

I learned how HTTP and REST work from the client side, how to debug with DevTools, and how to agree on API specs with backend developers. I also learned that frontend is not for me.

#### Prometheus and Grafana (Jan 2021 – Jun 2021)

My first team was Data Infra.

- **RDS monitoring.** Our Grafana dashboards read from AWS CloudWatch directly, and every person who opened a dashboard made more CloudWatch API calls, which cost money. I moved this to [YACE](https://github.com/nerdswords/yet-another-cloudwatch-exporter), which pulls CloudWatch metrics into Prometheus every 30 to 60 seconds. Grafana then read from Prometheus.
- **Alert thresholds from RDS tags.** I wrote a small Flask service that read the tags on each RDS instance and exported its alert thresholds as Prometheus metrics. One alert rule per metric could then use a different threshold for each database. For example, a database with critical data could alert earlier than others.

  ```text
  aws_rds_cpuutilization_average{dimension_DBInstanceIdentifier="my-aws-rds"}
  aws_rds_cpuutilization_threshold{dimension_DBInstanceIdentifier="my-aws-rds"}
  ```
