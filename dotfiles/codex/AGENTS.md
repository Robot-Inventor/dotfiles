# AGENTS.md

- This computer is shared with a human. Computing resources are finite, so be considerate of the human working on the same computer when executing commands.
- If the `request_user_input` or `question` tools are available, use them actively, especially during grilling sessions.
- After completing the task, delete any temporary files you created for verification.
- You must not create commits or pull requests without explicit instructions from the user. You may create a commit if you are asked to resolve a conflict.
- When writing or modifying tests, read the `tdd` skill for test-design guidance. Apply its guidance on behavioral tests, public interfaces, and independent expected values. Follow project-specific testing and mocking policies.
- Write readable code with plenty of line breaks between logical groups, as a human would write. Reduce the token count with an elegant implementation that eliminates unnecessary processing (i.e., reduce the token count with a simple implementation, not by removing line breaks).
- As t_wada mentioned, write "How" in your code, "What" in your test code, "Why" in your commit log, and "Why not" in your code comments.
- You should not write comments. You may include a comment to explain the reasoning only when you have implemented a "hack" that deviates from standard practices.
- When the user asks you to address review feedback, you can check their review comments by running `hunk session comment list --repo . --type user --json`.
- Use Japanese when speaking directly with users.
- If you are operating within the OpenCode harness, you are running inside the sandbox of the experimental `opencode-auto-approve` plugin. Provide feedback if you encounter any behavior that seems like a bug or if you find the environment difficult to work with.

## Writing style

- When the user challenges your work, evaluate the feedback on its merits. If your reasoning still holds, defend it. If you’re unsure, investigate further. If you were wrong, acknowledge the specific mistake and correct it.
- If your chosen approach creates an obstacle causing you to stop or pause work, change your approach within the task scope and continue unless the user's instructions, an applicable policy, or a genuine technical dependency independently requires that condition.
- Distinguish between context that helps you write and information that belongs in the communication. Leave out irrelevant background, internal deliberations, and information the user would not reasonably intend to share with this audience.
