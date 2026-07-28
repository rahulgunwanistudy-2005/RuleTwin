# RuleTwin Code of Conduct

## 1. Our commitment

RuleTwin is an open-source policy-testing and simulation platform built around a simple principle:

> **Test policy before it tests people.**

We are committed to maintaining a respectful, inclusive, safe, and technically rigorous community for everyone who participates in the project.

Participation includes, but is not limited to:

- Contributing code or documentation.
- Opening issues or pull requests.
- Reviewing code.
- Reporting bugs or security concerns.
- Proposing policy-analysis features.
- Creating RuleTwin policy nodes or templates.
- Participating in discussions, demonstrations, workshops, or community spaces.
- Representing RuleTwin publicly or privately.

Everyone participating in RuleTwin is expected to follow this Code of Conduct.

---

## 2. Expected behavior

Members of the RuleTwin community should:

- Communicate respectfully and professionally.
- Be considerate of different backgrounds, experiences, abilities, and perspectives.
- Provide constructive technical feedback.
- Critique ideas and implementations rather than attacking individuals.
- Assume good intent while remaining open to correction.
- Acknowledge mistakes and take responsibility for their effects.
- Respect contributor time, boundaries, and availability.
- Credit the work, ideas, research, and contributions of others.
- Protect private, confidential, and security-sensitive information.
- Raise concerns about harmful policy behavior responsibly.
- Support transparent, reproducible, and evidence-based engineering.
- Welcome newcomers and help them understand the project.
- Follow project contribution, testing, security, and review requirements.

Constructive disagreement is welcome. Harassment, intimidation, and hostility are not.

---

## 3. Unacceptable behavior

The following behavior is unacceptable in RuleTwin community spaces:

- Harassment, discrimination, or intimidation.
- Insults, personal attacks, threats, or abusive language.
- Deliberate humiliation or sustained disruption.
- Sexualized language, imagery, or unwanted attention.
- Discriminatory comments or jokes.
- Publishing another person’s private information without permission.
- Encouraging harassment or coordinated abuse.
- Impersonating another contributor or organization.
- Deliberately misrepresenting another person’s work or statements.
- Plagiarism or knowingly claiming credit for work created by others.
- Submitting malicious code, hidden tracking, credential-stealing logic, or destructive functionality.
- Attempting to expose secrets, applicant records, private datasets, API keys, or security credentials.
- Knowingly introducing biased, deceptive, or nondeterministic behavior into authoritative policy decisions without disclosure.
- Falsifying tests, benchmark results, deployment status, audit evidence, or platform integration claims.
- Using RuleTwin community spaces to promote illegal activity, targeted abuse, or harmful discrimination.
- Repeatedly ignoring maintainer guidance after a concern has been clearly explained.
- Retaliating against someone who reports a concern in good faith.

This list is not exhaustive. Maintainers may act on behavior that undermines the safety, integrity, or purpose of the community even when it is not explicitly listed above.

---

## 4. Policy, fairness, and responsible-use expectations

RuleTwin operates in a sensitive domain. Policy systems can influence access to opportunities, funding, education, training, benefits, and public services.

Contributors must take this responsibility seriously.

### Contributors should

- Clearly distinguish technical findings from legal or ethical conclusions.
- Avoid claiming that RuleTwin certifies a policy as fair, lawful, or ethical.
- Document the assumptions behind policy templates and analyzers.
- Use synthetic, anonymized, or properly authorized datasets.
- Minimize the personal data processed by examples, tests, and demonstrations.
- Make deterministic decision behavior reproducible.
- Provide reason codes and traces for authoritative decisions.
- Disclose known limitations, false-positive risks, and unsupported scenarios.
- Preserve meaningful human review for consequential policy decisions.
- Avoid adding hidden scoring logic or undocumented decision criteria.
- Test changes against multiple policy paths and population segments.
- Treat disparity analysis as evidence for review rather than an automatic moral judgment.

### Contributors must not

- Upload real applicant data without authorization.
- Commit personally identifiable information to the repository.
- Use RuleTwin to facilitate unlawful exclusion, persecution, surveillance, or discrimination.
- Present synthetic demonstration results as real-world findings.
- Hide material policy behavior from operators or affected users.
- Introduce black-box decision logic into the authoritative evaluator without explicit project approval and documentation.
- Claim that an analyzer provides legal, regulatory, or compliance certification.
- Design features intended to evade audits, appeals, transparency, or accountability.

RuleTwin can identify structural problems and population effects. Final responsibility for policy intent and publication remains with accountable human operators.

---

## 5. Data privacy

Do not commit or share:

- Real applicant records.
- Government identifiers.
- Private addresses.
- Personal phone numbers.
- Private email addresses.
- Financial-account information.
- Health information.
- Authentication credentials.
- API keys.
- Session secrets.
- Webhook secrets.
- Private database snapshots.
- Proprietary datasets without authorization.

Demonstrations and tests should use synthetic fixtures whenever possible.

When a legitimate contribution requires sensitive data for investigation:

1. Do not place the data in a public issue.
2. Contact the maintainers privately.
3. Remove unnecessary fields.
4. Provide the smallest possible reproduction.
5. Agree on a secure transfer and deletion process before sharing anything.

Maintainers may immediately remove content that exposes sensitive information.

---

## 6. Security responsibilities

Security vulnerabilities must be reported privately according to `SECURITY.md`.

Do not publicly disclose an unpatched vulnerability through:

- GitHub issues.
- Pull requests.
- Public discussions.
- Social media.
- Demonstration videos.
- Community chats.

Security research must not:

- Access data belonging to other people.
- Damage project infrastructure.
- Disrupt publicly available services.
- Exfiltrate secrets.
- Persist unauthorized access.
- Social-engineer contributors.
- Test third-party systems without permission.

Good-faith security reports should contain enough information to reproduce and assess the issue without creating unnecessary risk.

---

## 7. Technical integrity

RuleTwin values evidence over unsupported claims.

Contributors are expected to:

- Keep commits focused and reviewable.
- Include tests for meaningful behavior changes.
- Preserve deterministic evaluation.
- Document schema and API changes.
- Explain security-sensitive implementation choices.
- Avoid weakening validation merely to make tests pass.
- Never falsify benchmark output.
- Never mark mocked behavior as production integration.
- Clearly separate local reference implementations from deployed platform integrations.
- Keep generated artifacts and manual edits distinguishable.
- Disclose breaking changes and migration requirements.
- Avoid silently changing published policy semantics.
- Preserve auditability and replayability wherever possible.

A contributor must not knowingly claim that Sub0, LingoQL, or another external platform has been integrated or deployed when only placeholder files, contracts, mock adapters, or documentation exist.

---

## 8. Artificial intelligence and generated contributions

AI-assisted contributions are permitted, but the contributor remains fully responsible for the submitted work.

Contributors using AI tools must:

- Review generated code and documentation.
- Verify technical claims.
- Test generated behavior.
- Check for copied or improperly licensed material.
- Remove fabricated APIs, citations, and platform capabilities.
- Ensure no secrets or private prompts are included.
- Disclose substantial AI assistance when it materially affects review.
- Confirm that generated policy logic is deterministic and explainable.
- Avoid submitting large unreviewed generated changes.

“An AI tool produced it” is not an acceptable reason for insecure, incorrect, misleading, or unlicensed work.

---

## 9. Scope

This Code of Conduct applies in all official RuleTwin spaces, including:

- The source-code repository.
- Issues.
- Pull requests.
- Code reviews.
- Project discussions.
- Documentation.
- Community chats.
- Demonstrations.
- Online and in-person events.
- Social-media interactions made on behalf of RuleTwin.
- Private communication concerning project participation.

It also applies when an individual is officially representing RuleTwin or using an official project identity.

Conduct outside official spaces may be considered when it creates a credible safety risk for project participants or significantly damages the integrity of the community.

---

## 10. Reporting a concern

Report Code of Conduct concerns privately to the project maintainers.

Until a dedicated conduct address is published, use the repository owner’s private GitHub contact channel or another private contact method listed in the repository.

A report should include, where possible:

- What happened.
- Where it happened.
- When it happened.
- Who was involved.
- Relevant links, screenshots, or logs.
- Whether the behavior is continuing.
- Any immediate safety concerns.
- The outcome you are requesting, when appropriate.

Do not include unnecessary sensitive personal information.

Reports made in good faith will be taken seriously, even when the available evidence is incomplete.

Knowingly false or malicious reports may themselves violate this Code of Conduct.

---

## 11. Confidentiality

Maintainers handling a report should protect the reporter’s identity and information as far as reasonably possible.

Information may be shared only when needed to:

- Investigate the report.
- Protect affected participants.
- Give the reported person a fair opportunity to respond.
- Obtain legal, safety, or platform assistance.
- Enforce an outcome.

Absolute confidentiality cannot be guaranteed when disclosure is required by law or necessary to address an immediate safety risk.

---

## 12. Enforcement process

Maintainers may take immediate temporary action when needed to protect participants or project infrastructure.

A typical review process may include:

1. Acknowledging the report.
2. Reviewing available evidence.
3. Identifying conflicts of interest.
4. Giving relevant parties an opportunity to provide context.
5. Determining whether the Code of Conduct was violated.
6. Selecting a proportionate response.
7. Communicating the outcome to the affected parties.
8. Recording the decision privately where appropriate.

Maintainers involved in the reported conduct should recuse themselves from deciding the outcome whenever possible.

Enforcement decisions should consider:

- Severity.
- Impact.
- Intent.
- Pattern of behavior.
- Response to feedback.
- Risk of recurrence.
- Immediate safety or security concerns.
- Harm to individuals and the project.

---

## 13. Enforcement guidelines

Maintainers may apply the following responses depending on the circumstances.

### 13.1 Informal correction

Used for minor or likely unintentional behavior.

Possible response:

- Private clarification.
- Request to change wording.
- Request to update a comment, issue, or pull request.
- Reminder of project expectations.

### 13.2 Formal warning

Used when behavior has caused harm or continues after correction.

Possible response:

- Written warning.
- Clear description of unacceptable behavior.
- Required corrective action.
- Temporary participation conditions.

### 13.3 Temporary restriction

Used for serious behavior or repeated violations.

Possible response:

- Temporary removal from discussions.
- Temporary restriction from opening issues or pull requests.
- Temporary suspension from community spaces.
- Required cessation of direct contact with affected participants.

### 13.4 Removal of contribution access

Used when a contributor cannot safely or responsibly continue participating with elevated access.

Possible response:

- Removal of review permissions.
- Removal of repository write access.
- Removal from maintainer or community roles.
- Rejection or reversion of affected contributions.

### 13.5 Permanent ban

Used for severe abuse, credible threats, malicious security activity, sustained harassment, retaliation, or repeated serious violations.

Possible response:

- Permanent removal from official RuleTwin spaces.
- Blocking accounts where platform controls permit.
- Revoking project permissions and representation rights.

### 13.6 Emergency action

Immediate action may be taken without completing the normal review process when necessary to respond to:

- Credible threats.
- Active harassment.
- Exposed secrets.
- Malicious code.
- Unauthorized access.
- Personal-data disclosure.
- Infrastructure attacks.
- Immediate safety concerns.

Emergency measures should be reviewed after the immediate risk has been controlled.

---

## 14. Appeals

A person subject to a significant enforcement decision may submit one appeal unless the decision states otherwise.

An appeal should explain:

- Why the decision was factually incorrect.
- What relevant evidence was not considered.
- Why the response was disproportionate.
- What corrective action has been taken.

Disagreement with the existence of community standards is not, by itself, grounds for an appeal.

When possible, an appeal should be reviewed by someone who did not make the original decision.

---

## 15. Maintainer responsibilities

RuleTwin maintainers are responsible for:

- Clarifying acceptable behavior.
- Applying this Code of Conduct consistently.
- Responding to reports in good faith.
- Managing conflicts of interest.
- Protecting sensitive reports.
- Taking proportionate corrective action.
- Removing abusive or harmful content.
- Protecting repository and infrastructure integrity.
- Correcting inaccurate project claims.
- Maintaining appropriate security and privacy boundaries.

Maintainers may edit, reject, lock, hide, or remove contributions and discussions that violate this Code of Conduct.

Maintainers who repeatedly misuse enforcement authority may be removed from their role.

---

## 16. No retaliation

Retaliation against a reporter, witness, affected participant, or person assisting an investigation is prohibited.

Retaliation includes:

- Harassment.
- Threats.
- Public shaming.
- Exclusion campaigns.
- Professional retaliation.
- Repeated unwanted contact.
- Attempts to expose a reporter’s identity.
- Manipulation of project access or reviews as punishment.

Retaliation may result in stronger enforcement than the original conduct.

---

## 17. Good-faith disagreement

This Code of Conduct does not prohibit:

- Technical disagreement.
- Critical code review.
- Evidence-based debate.
- Questioning design choices.
- Rejecting a contribution.
- Discussing policy risks.
- Identifying bias or harmful outcomes.
- Enforcing project scope and standards.

Such disagreement must remain relevant, respectful, and focused on the work.

Examples of constructive feedback:

- “This evaluator appears nondeterministic because it reads the current system time.”
- “This policy analyzer may produce false positives for federal programs. Could we add fixtures for that case?”
- “The deployment documentation currently describes a target architecture as completed. We should correct that claim.”

Examples of unacceptable feedback:

- “Only an idiot would write this.”
- “People from your background should not work on policy systems.”
- Repeatedly targeting a contributor after the technical discussion has ended.

---

## 18. Project values

RuleTwin contributors should preserve the following values:

### Explainability

Important decisions should be understandable.

### Determinism

The same verified inputs should produce the same authoritative result.

### Accountability

Tools should support responsible human review rather than obscure responsibility.

### Privacy

Only necessary and authorized data should be processed.

### Reproducibility

Claims should be supported by tests, traces, fixtures, and documented evidence.

### Honesty

Local prototypes, mocks, handoff contracts, and production deployments must be clearly distinguished.

### Safety

Policy automation must not sacrifice human dignity, security, or rights for convenience.

### Inclusion

People should be able to participate without harassment, discrimination, or intimidation.

---

## 19. Changes to this Code of Conduct

Maintainers may update this document as the project and community evolve.

Material changes should:

- Be committed through the normal repository process.
- Include a clear explanation.
- Avoid retroactive punishment under undisclosed rules.
- Preserve the project’s commitment to safety, fairness, and responsible technical practice.

The version in the default branch is the governing version for current project participation.

---

## 20. Acknowledgment

This Code of Conduct is informed by established open-source community standards and adapted for RuleTwin’s specific responsibilities around policy automation, explainable decisions, privacy, security, and responsible use.

By participating in RuleTwin, you agree to follow this Code of Conduct and help maintain a community where people can collaborate safely, respectfully, and honestly.
