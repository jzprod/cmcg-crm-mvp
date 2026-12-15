// CMCG Agent one-file installer: a small window with one button. The app's files are
// inside this .exe (payload.zip); they are unpacked to a temporary folder and
// install.ps1 -Auto does the rest (no question, no command to type).
using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Threading.Tasks;
using System.Windows.Forms;

static class Setup {
  static string Install() {
    string dir = Path.Combine(Path.GetTempPath(), "cmcg-agent-setup");
    if (Directory.Exists(dir)) Directory.Delete(dir, true);
    Directory.CreateDirectory(dir);
    string zip = Path.Combine(dir, "payload.zip");
    using (Stream source = Assembly.GetExecutingAssembly().GetManifestResourceStream("payload.zip"))
    using (FileStream file = File.Create(zip)) source.CopyTo(file);
    string files = Path.Combine(dir, "files");
    ZipFile.ExtractToDirectory(zip, files);
    // Output goes to a file, not a pipe: the app started by the installer would keep a pipe open.
    string log = Path.Combine(dir, "install.log");
    string script = Path.Combine(files, "install.ps1").Replace("'", "''");
    ProcessStartInfo info = new ProcessStartInfo("powershell.exe", "-NoProfile -ExecutionPolicy Bypass -Command \"try { & '" + script + "' -Auto *> '" + log.Replace("'", "''") + "' } catch { $_ | Out-File '" + log.Replace("'", "''") + "' -Append; exit 1 }\"");
    info.UseShellExecute = false;
    info.CreateNoWindow = true;
    using (Process process = Process.Start(info)) {
      process.WaitForExit();
      if (process.ExitCode != 0) return File.Exists(log) ? File.ReadAllText(log) : "Code " + process.ExitCode;
    }
    return "";
  }

  [STAThread]
  static int Main(string[] args) {
    if (args.Length > 0 && args[0].ToUpperInvariant() == "/Q") { string failed = Install(); if (failed.Length > 0) Console.Error.WriteLine(failed); return failed.Length > 0 ? 1 : 0; }
    Application.EnableVisualStyles();
    Form form = new Form();
    form.Text = "CMCG Agent";
    form.ClientSize = new Size(460, 210);
    form.FormBorderStyle = FormBorderStyle.FixedDialog;
    form.MaximizeBox = false;
    form.StartPosition = FormStartPosition.CenterScreen;
    form.BackColor = Color.White;
    form.Font = new Font("Segoe UI", 10f);
    Label title = new Label();
    title.Text = "Installer CMCG Agent";
    title.Font = new Font("Segoe UI", 15f, FontStyle.Bold);
    title.ForeColor = Color.FromArgb(22, 128, 74);
    title.SetBounds(24, 20, 410, 34);
    Label text = new Label();
    text.Text = "L'application s'installe sur ce PC et s'ouvre toute seule.\nUne icône « CMCG Agent » est ajoutée sur le bureau.";
    text.SetBounds(24, 62, 410, 50);
    ProgressBar bar = new ProgressBar();
    bar.Style = ProgressBarStyle.Marquee;
    bar.SetBounds(24, 120, 410, 14);
    bar.Visible = false;
    Button go = new Button();
    go.Text = "Installer";
    go.SetBounds(304, 152, 130, 38);
    go.BackColor = Color.FromArgb(22, 128, 74);
    go.ForeColor = Color.White;
    go.FlatStyle = FlatStyle.Flat;
    go.Click += async delegate {
      go.Enabled = false;
      bar.Visible = true;
      text.Text = "Installation en cours… cela peut prendre une à deux minutes.\nNe fermez pas cette fenêtre.";
      string failed;
      try { failed = await Task.Run(() => Install()); } catch (Exception error) { failed = error.Message; }
      bar.Visible = false;
      if (failed.Length > 0) {
        text.Text = "L'installation n'a pas abouti.";
        MessageBox.Show(form, failed, "CMCG Agent", MessageBoxButtons.OK, MessageBoxIcon.Error);
        go.Enabled = true;
        return;
      }
      MessageBox.Show(form, "CMCG Agent est installé et s'ouvre.\n\nPour le rouvrir : icône « CMCG Agent » sur le bureau.\nLe fichier « CMCG Agent - Infos » sur le bureau rappelle les adresses.", "CMCG Agent", MessageBoxButtons.OK, MessageBoxIcon.Information);
      form.Close();
    };
    form.Controls.AddRange(new Control[] { title, text, bar, go });
    form.AcceptButton = go;
    Application.Run(form);
    return 0;
  }
}
