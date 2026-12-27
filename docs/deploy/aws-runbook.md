# AWS demo runbook

**Status: not run on AWS yet.** The scripts passed the local checks listed at the end. Nothing below has been measured on AWS.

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
- AWS advertises a [free trial for t4g.small](https://aws.amazon.com/ec2/instance-types/t4/) until 2027-12-31. The estimate does not count on it.

## Steps

### Once, by the account owner

These steps need a person. The scripts never ask for a password, a card or a code.

1. Create the AWS account and enter the payment card.
2. Turn on MFA for the root user.
3. Create a user for daily work with MFA and administrator access. Do not create access keys for the root user.
4. Install the AWS CLI with `brew install awscli`, then sign in to that user in the terminal. `aws sts get-caller-identity` must print the account number.
5. Create the budgets, then confirm in the console that both exist:

   ```bash
   deploy/budget.sh you@example.com
   ```

   A budget sends an email and stops nothing, and its figures lag by hours. The shutdown timer and the teardown are what limit the cost.

### For each demo

6. Start Docker, commit all changes and deploy. The script shows the account, the region and the allowed address, and asks before it creates anything:

   ```bash
   deploy/deploy.sh
   ```

   It opens the demo to the current public address only. If that address changes, run the script again.

   `deploy.sh` then creates the image repositories and the keys, creates the stack, sets up the instance, seeds 300 synthetic requests and runs the smoke test.
7. Open the printed address. Copy the API key with the printed command, which does not show it.
8. Capture the evidence below.
9. Delete everything on the same day, and type the stack name when asked:

   ```bash
   deploy/teardown.sh
   ```

## Evidence to capture

- [ ] The output of `deploy.sh`, including the smoke test
- [ ] The dashboard in the browser, with the address visible
- [ ] The stack's resources in CloudFormation
- [ ] The log streams in `/llm-obs/demo`
- [ ] The two budgets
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
