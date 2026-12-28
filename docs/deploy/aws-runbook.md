# AWS demo runbook

**Status: nothing is deployed yet.** The scripts passed the local checks listed at the end. Nothing below has been measured on AWS.

Done on AWS so far, on 2026-12-26:

- The account owner signed in with `aws login`. The account is on the Free plan and had no budget.
- `budget.sh` created the budget `llm-obs-zero-spend`. AWS returned it with one email subscriber, an alert above 0.01 USD of actual usage, and credits left out.
- The budget `llm-obs-monthly-10-usd` does not exist yet. `deploy.sh` refuses to run without it.

This is a demo that lives for a few hours: one instance, mock providers and synthetic data. It is not a production setup. There is no TLS, no backup and no second instance.

## Design

```mermaid
flowchart LR
  dev["Mac: deploy.sh"] -->|push images| ecr[("Private ECR")]
  dev -->|keys| ssm[("Parameter Store")]
  dev -->|setup through Run Command| ec2
  browser["Browser, one address range"] -->|port 80| ec2["EC2 t4g.small<br/>nginx, backend, MongoDB"]
  ecr --> ec2
  ssm --> ec2
  ec2 --> logs["CloudWatch Logs, 7 days"]
```

| Decision | Reason |
| --- | --- |
| One instance with Compose, not ECS or EKS | The goal is a reproducible deployment that costs cents. The price is that the instance is a single point of failure. |
| Setup through Run Command, not user data | Run Command returns its output and exit status to the script and can be repeated. A failing user data script leaves only a log file on the instance. |
| User data sets a shutdown timer and nothing else | The instance terminates itself after 4 hours, even when the setup or the person forgets it. Rebooting the instance clears the timer. |
| No SSH and no port 22 | Systems Manager needs no open port and no key pair. |
| Metadata hop limit of 1 | Containers cannot reach the credentials of the instance role. Docker itself runs on the host, so it can still write logs. |
| An explicit deny for other parameters | `AmazonSSMManagedInstanceCore` lets an instance read every parameter in the account. |
| Private ECR | The repository and its images stay private. |
| MongoDB on the instance's own disk | The data is synthetic. It disappears with the instance. |

The API key travels over plain HTTP. That is acceptable only because the port is open to one address range, the providers are mocks and the key is deleted with the demo.

## Cost

Prices for US East (Ohio), without tax, checked on 2026-12-26.

| Resource | Price | Per hour | Source |
| --- | --- | --- | --- |
| t4g.small | 0.0168 USD per hour | 0.0168 USD | [EC2 On-Demand](https://aws.amazon.com/ec2/pricing/on-demand/) |
| Public IPv4 address | 0.005 USD per hour | 0.0050 USD | [VPC](https://aws.amazon.com/vpc/pricing/) |
| 16 GB gp3 disk | 0.08 USD per GB-month | 0.0018 USD | [EBS](https://aws.amazon.com/ebs/pricing/) |
| **Total while it runs** | | **0.0236 USD** | |

- **A 3-hour demo costs about 0.07 USD**, calculated from this table and not measured.
- Images in ECR cost 0.10 USD per GB-month ([ECR](https://aws.amazon.com/ecr/pricing/)) until teardown. The two images take about 0.1 GB, which is about 0.01 USD per month.
- Logs should stay inside the free 5 GB ([CloudWatch](https://aws.amazon.com/cloudwatch/pricing/)). Standard parameters and Run Command on EC2 have no extra charge ([Systems Manager](https://aws.amazon.com/systems-manager/pricing/)).
- AWS lists t4g.small as [eligible for the Free Tier](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/ec2-free-tier-usage.html), and it also advertises a [free trial for t4g.small](https://aws.amazon.com/ec2/instance-types/t4/) until 2027-12-31. The estimate does not count on either.

## Steps

### Once, by the account owner

These steps need a person. The scripts never ask for a password, a card or a code.

The account uses the [new AWS sign-up](https://docs.aws.amazon.com/accounts/latest/reference/sign-up-for-aws.html), which differs from older guides: it has no root user and no separate administrator user. An AWS Builder ID owns the account and signs in as an administrator.

1. Sign up for AWS. AWS chooses the Region from the contact address. For this account it is `us-east-2`, which the scripts also use by default.
2. Turn on MFA in AWS Settings. If the account was opened with a Google, Apple, GitHub or Amazon login, secure that login with MFA too.
3. Install the AWS CLI, version 2.32 or later, with `brew install awscli`.
4. Sign in from the terminal. A browser page opens, where you choose the project and approve:

   ```bash
   aws configure set region us-east-2 --profile llm-obs
   aws login --profile llm-obs
   export AWS_PROFILE=llm-obs
   ```

   This creates [temporary credentials](https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-sign-in.html) that last up to 12 hours, so no access key is needed. The scripts use the profile named in `AWS_PROFILE`. `aws logout --profile llm-obs` ends the session.
5. Create the budgets, then confirm in the console that both exist:

   ```bash
   deploy/budget.sh you@example.com
   ```

   A budget sends an email and stops nothing, and its figures lag by hours. The shutdown timer and the teardown are what limit the cost. The budgets [leave credits out](https://docs.aws.amazon.com/aws-cost-management/latest/APIReference/API_budgets_CostTypes.html), so they show real usage even while credits pay for it. AWS requires each recipient to [verify the email address](https://docs.aws.amazon.com/cost-management/latest/userguide/create-cost-budget.html) before it sends alerts.

#### Free or paid plan

| | Free plan | Paid plan |
| --- | --- | --- |
| What pays for the demo | Credits. Nothing is charged to a card. | Credits first, then the card |
| When it ends | After 6 months or when the credits are used up, whichever comes first | It does not end |
| Extra protection | The plan itself | A [spend limit](https://docs.aws.amazon.com/accounts/latest/reference/sign-in-new.html) in AWS Settings |

EC2, ECR, CloudFormation, Systems Manager, CloudWatch Logs, IAM and Budgets are all [included in the Free Tier](https://docs.aws.amazon.com/accounts/latest/reference/supported-services-sign-up-new.html) of the new sign-up, so the demo should not need an upgrade. Whether AWS applies further limits to this account, for example on instance types, shows only when the stack is created.

### For each demo

6. Start Docker, commit all changes and deploy. The script shows the account, the region and the allowed address, and asks before it creates anything:

   ```bash
   deploy/deploy.sh
   ```

   It opens the demo to the current public address only. If that address changes, run the script again.

   `deploy.sh` then creates the image repositories and the keys, creates the stack, sets up the instance, seeds 300 synthetic requests and runs the smoke test.
7. Open the printed address. Copy the API key with the printed command, which does not show it.
8. Record the evidence below. This writes most of it to a file and masks the account number and the addresses:

   ```bash
   deploy/evidence.sh > ~/llm-obs-evidence.txt
   ```
9. Delete everything on the same day, and type the stack name when asked:

   ```bash
   deploy/teardown.sh
   ```

## Evidence to capture

- [ ] The output of `deploy.sh`, including the smoke test
- [ ] The dashboard in the browser, with the address visible
- [ ] `~/llm-obs-evidence.txt`: the stack, the instance, the log streams and the two budgets
- [ ] The output of `teardown.sh`
- [ ] The bill two days later

Hide the account number and the email address before sharing a picture.

## Teardown checklist

- [ ] `teardown.sh` ends with "Nothing is left except the budgets."
- [ ] The EC2 console for US East (Ohio) shows no running instance and no volume.
- [ ] Two days later, the bill shows no new charges.

Run `teardown.sh` also when the instance has already terminated itself: the images and the keys are still there.

## If something fails

| Symptom | Next step |
| --- | --- |
| The stack fails to create | Read the events in CloudFormation, run `teardown.sh`, fix the cause and deploy again. |
| The setup on the instance fails | `deploy.sh` prints the output. Fix the cause and run it again. |
| The page does not load | Your address may have changed. Run `deploy.sh` again. |
| You need a shell on the instance | Use Session Manager in the EC2 console. The stack is in `/opt/llm-obs`. |

## Checked without AWS

| Check | How to repeat it |
| --- | --- |
| Teardown: exact deletions, repeat run, wrong confirmation, foreign stack, leftovers, expired sign-in | `deploy/test/teardown-test.sh` |
| Compose file, images, seed and smoke test | `deploy/test/local-stack.sh` |
| Template and scripts | `cfn-lint deploy/stack.yaml` and `shellcheck -x -P deploy deploy/*.sh deploy/*/*.sh` |

Only AWS can show that the role's permissions are sufficient, that the instance registers with Systems Manager, that logs arrive in CloudWatch, that the stack fits on a t4g.small, that the timer terminates the instance and what the demo really costs.
