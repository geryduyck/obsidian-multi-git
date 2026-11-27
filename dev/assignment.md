This is teh start of a new project.
We're building a plugin for Obsidan.

Use skilldex context7 if you need any documentation.

---

useful examples for the use case (existing obsidian plugins), dont copy themn butthey can be inspirational.

- /Users/gery.duyck/code/Obsidian/obsidian-git (existing obsidian git plugin)
- /Users/gery.duyck/code/Obsidian/claudian (claude code plugin in obsidian, i like the GUI aspect of this plugin and the way options are visualised and presented)

Consult sources above only after reading and understanding the below requirements

---

We need to create a plugin to handle multiple git repositories managed in one Obsidian vault. (longs sory short, the vault in my case represents a client, and each sub folder a project in an independent repo, but they are related).

There are a few git plugins, but none of them offer flexibility to work in a nice UI with multiple repos.

The git repositories can be at any sub-level in the main obsidian vault.
teh plugin should scan the main vault for ant subfolder containing a distinct repo and surface it in teh interface.

The plugin should offer an easy to use 'claudian like' user interface to manage git repositories in a graphical way. The plugin opens in the right side bar.

Prominent in the interface should be a repo selection dropdown, where each found git repository is listed, to use any functioanlity the user needs to select in which repo he needs to work. the last opened repo is saved for the next usage.

All main and commonly git features should be included

- creating and switching between branches, this should be intuitive, each branch will need a color code, so it's easy to follow up on.  functionally what i want to do here is easily create a new branch when I'm working in a folder so that i can specifically budle teh work im working on. it must be possible to switch between branches locally.  this updates the active branch so the main vault is set to be working in the correct branch. the multi-git plugin needs to assist in this flow.

- possibility to perform local commits to 'fix save' your current work into a commit. complete with the option to list any changes and to stage/unstage what needs to be staged.

- overview of commits with easy to use option to merge into main and create PRs.
- two flows need to be supported, one where you locally merge a PR/Commit ito main, and one where you make a PR to the remote source, so it can be reviewed. 

- if you are the reviewer, incoming remote PRs must be listed intuitively so that you can perform a review on the changes, when you review the PR.
- the comparison is always done to the main branch
- when merge conflicts are discovered they need to be manageable in an easy to use judgement to keep local/use remote. (this is important to collaborate on teh same repo, teh feature must be easy to use, even for non tech savvy people) 

- Show git graph of all different commits etc

---

Todo - analyse the demands & requirements
Refine on a functional level and reason with me to create an implementation plan.
When all is clear, we can start implementation. 