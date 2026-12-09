# Deploy the Email Spam Detector on an Ubuntu Server

This guide shows you how to put your Email Spam Detector app on a cloud server so anyone can open it in a web browser at `http://YOUR_SERVER_IP`.

How it works:

```
Visitor's Browser -> Caddy (handles web traffic on port 80) -> Your Python App (runs on port 8000)
```

> **How to follow this guide:**
> 1. Copy the command inside a grey code box.
> 2. Paste it into your terminal (on Windows PowerShell, **right-click** to paste; on Mac/Linux, press **Ctrl + Shift + V** or **Cmd + V**).
> 3. Press **Enter** and wait for it to finish before moving to the next box.

---

## Before You Start

Make sure you have:
- An **Ubuntu server** (Ubuntu 22.04 or 24.04) on Excloud (or any cloud provider).
- **Port 80 open** in your cloud server's Firewall / Security settings (allow traffic from `0.0.0.0/0`). Port 80 is what web browsers use to load `http://` websites.

---

## Part 1: On Your Own Computer

Run all of Part 1 on **your own laptop/PC**, not on the server.

Open your terminal **inside your project folder**:
- **Windows:** Open **PowerShell**
- **Mac or Linux:** Open **Terminal**

### Step 1: Create an SSH key

An SSH key is like a digital key pair that lets you log in to your server safely without typing a password.

Run the command for your computer:

**Windows (PowerShell):**

```powershell
mkdir .ssh -Force; ssh-keygen -t ed25519 -f .\.ssh\id_ed25519
```

**Mac or Linux (Terminal):**

```bash
mkdir -p .ssh && ssh-keygen -t ed25519 -f .ssh/id_ed25519
```

What happens next:
1. It will ask `Enter passphrase (empty for no passphrase):` and then ask again to confirm. Just press **Enter** both times (it is normal if nothing appears when you type).
2. If it asks `Overwrite (y/n)?`, type **n** and press **Enter** (that means you already have a key).
3. You now have two files inside the `.ssh` folder:
   - `id_ed25519` — your **private key** (keep this secret, never share it).
   - `id_ed25519.pub` — your **public key** (safe to share with your server).

### Step 2: Hide your private key from Git

This makes sure GitHub never uploads your secret `.ssh` folder.

**Windows (PowerShell):**

```powershell
Add-Content .gitignore ".ssh/"
```

**Mac or Linux (Terminal):**

```bash
echo ".ssh/" >> .gitignore
```

### Step 3: Copy your public key

Print your public key on the screen:

**Windows (PowerShell):**

```powershell
Get-Content .\.ssh\id_ed25519.pub
```

**Mac or Linux (Terminal):**

```bash
cat .ssh/id_ed25519.pub
```

Copy the **entire line** it prints (it starts with `ssh-ed25519`).

Paste that line into the **SSH Key** box in your Excloud dashboard when creating your Ubuntu server.

> **Important:** Only paste the `.pub` file (`id_ed25519.pub`). Never share `id_ed25519`.

### Step 4: Log in to your server

Replace `USERNAME` (usually `ubuntu`) and `SERVER_IP` with the IP address shown in your cloud dashboard, then run this from your **project folder**:

**Windows (PowerShell):**

```powershell
ssh -i .\.ssh\id_ed25519 USERNAME@SERVER_IP
```

**Mac or Linux (Terminal):**

```bash
ssh -i .ssh/id_ed25519 USERNAME@SERVER_IP
```

- The first time you connect, it asks `Are you sure you want to continue connecting?`. Type **yes** and press **Enter**.
- You are logged in when the prompt changes to something like `ubuntu@server:~$`.

---

## Part 2: On the Server

Run all remaining steps **on the server** (inside that same SSH terminal).

### Step 5: Update Ubuntu and install Python and Git

```bash
sudo apt update && sudo apt install -y python3-venv python3-pip git
```

> If a pink or purple screen pops up asking a question, just press **Enter**.

### Step 6: Add extra backup memory (Swap)

If your server only has 1 GB of RAM, TensorFlow can run out of memory and crash. This command creates 2 GB of backup memory on the disk:

```bash
sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile && echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
```

*(You can check your server's RAM anytime by running `free -h`.)*

### Step 7: Download the project

```bash
cd ~ && git clone https://github.com/tanishq-latent/Email-spam-detection.git && cd Email-spam-detection
```

### Step 8: Create a virtual environment

A virtual environment keeps this project's Python packages separate from everything else on the server.

```bash
python3 -m venv venv && source venv/bin/activate
```

You will now see `(venv)` at the start of your terminal line.

### Step 9: Install the Python packages

```bash
pip install --no-cache-dir fastapi uvicorn nltk tensorflow==2.20.0 keras==3.10.0
```

> This takes **3 to 5 minutes** because TensorFlow is large. Please wait until it finishes.

### Step 10: Test that the app works

```bash
uvicorn main:app --host 127.0.0.1 --port 8000
```

Wait until you see **`MODEL LOADED`** and **`Application startup complete`**.

Now press **Ctrl + C** to stop the test. Next, we will make it run automatically in the background.

### Step 11: Run the app 24/7 in the background

Copy this **entire box** and paste it all at once:

```bash
sudo tee /etc/systemd/system/spamapp.service > /dev/null <<EOF
[Unit]
Description=Email Spam Detection App
After=network.target

[Service]
User=$USER
WorkingDirectory=$HOME/Email-spam-detection
ExecStart=$HOME/Email-spam-detection/venv/bin/uvicorn main:app --host 127.0.0.1 --port 8000
Restart=always

[Install]
WantedBy=multi-user.target
EOF
```

Turn on the background service:

```bash
sudo systemctl daemon-reload && sudo systemctl enable --now spamapp
```

Check that it is running:

```bash
sudo systemctl status spamapp --no-pager
```

Look for **`active (running)`** in the output. (If it shows `---` or waits, press **q** to exit.)

### Step 12: Install Caddy (the web server)

Caddy lets normal web browsers reach your app on port 80. Copy this **entire box** and paste it all at once:

```bash
sudo apt install -y debian-keyring debian-archive-keyring apt-transport-https curl
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list
sudo chmod o+r /usr/share/keyrings/caddy-stable-archive-keyring.gpg /etc/apt/sources.list.d/caddy-stable.list
sudo apt update && sudo apt install -y caddy
```

### Step 13: Connect Caddy to your app

```bash
echo ':80 {
    reverse_proxy 127.0.0.1:8000
}' | sudo tee /etc/caddy/Caddyfile
```

Restart Caddy so it loads the new settings:

```bash
sudo systemctl restart caddy
```

---

## Part 3: Open Your App

Find your server's public IP address:

```bash
curl -4 ifconfig.me
```

Open your web browser and go to:

```
http://YOUR_SERVER_IP
```

Paste any email text and click **Analyze**. Your model is now live!

---

## Bonus: Use a Domain Name with Free HTTPS

If you own a domain name (like `example.com`):
1. Point your domain's **A record** to your server IP.
2. Open **port 443** in your cloud firewall.
3. Run this command (replace `yourdomain.com` with your real domain):

```bash
echo 'yourdomain.com {
    reverse_proxy 127.0.0.1:8000
}' | sudo tee /etc/caddy/Caddyfile && sudo systemctl restart caddy
```

Caddy will set up a free HTTPS certificate automatically.

---

## Useful Commands (On the Server)

| What you want to do | Command |
|---|---|
| View app logs (press Ctrl + C to exit) | `sudo journalctl -u spamapp -f` |
| Restart the app | `sudo systemctl restart spamapp` |
| Stop the app | `sudo systemctl stop spamapp` |
| View Caddy logs (press Ctrl + C to exit) | `sudo journalctl -u caddy -f` |
| Restart Caddy | `sudo systemctl restart caddy` |
| Update the app after pushing new code | `cd ~/Email-spam-detection && git pull && sudo systemctl restart spamapp` |

---

## Troubleshooting

| Problem | How to fix it |
|---|---|
| Windows says `ssh-keygen is not recognized` | Open **Settings -> System -> Optional features -> Add a feature** and install **OpenSSH Client**. Then reopen PowerShell. |
| `Permission denied (publickey)` when running `ssh` | Make sure you run `ssh` inside your **project folder** (where `.ssh` is). If it still fails, repeat **Step 3** and recreate the server with that public key. |
| `UNPROTECTED PRIVATE KEY FILE` error | **Windows:** `icacls .\.ssh\id_ed25519 /inheritance:r /grant:r "$($env:USERNAME):F"`<br>**Mac/Linux:** `chmod 600 .ssh/id_ed25519` |
| `WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!` | Run `ssh-keygen -R SERVER_IP` (replace `SERVER_IP` with your server's IP), then run your `ssh` command again and type **yes**. |
| Browser keeps loading or says "can't reach site" | Port **80** is blocked in your cloud firewall. Open port 80 for `0.0.0.0/0`. |
| Browser shows **502 Bad Gateway** | The Python app is not running. Check the error logs with `sudo journalctl -u spamapp -n 50`. |
| `pip install` stops and says **Killed** | Your server ran out of RAM. Complete **Step 6** (Swap), then run **Step 9** again. |
| `(venv)` disappeared from your terminal | Run `cd ~/Email-spam-detection && source venv/bin/activate`. |
