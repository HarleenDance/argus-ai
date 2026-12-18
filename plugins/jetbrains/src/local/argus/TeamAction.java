package local.argus;

import com.intellij.ide.BrowserUtil;
import com.intellij.ide.util.PropertiesComponent;
import com.intellij.openapi.actionSystem.AnAction;
import com.intellij.openapi.actionSystem.AnActionEvent;
import com.intellij.openapi.application.ApplicationManager;
import com.intellij.openapi.ide.CopyPasteManager;
import com.intellij.openapi.project.Project;
import com.intellij.openapi.ui.Messages;
import org.jetbrains.annotations.NotNull;

import java.awt.datatransfer.StringSelection;
import java.io.File;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.Set;
import java.util.concurrent.TimeUnit;

public abstract class TeamAction extends AnAction {
    private static final String KEY = "argus.team.origin";
    private static final String TITLE = "Argus AI";

    static String origin(String raw) {
        URI url = URI.create(raw.trim());
        boolean local = url.getHost() != null && Set.of("localhost","127.0.0.1","[::1]").contains(url.getHost());
        if (url.getHost() == null || url.getUserInfo() != null || url.getQuery() != null || url.getFragment() != null
                || !(url.getPath().isEmpty() || "/".equals(url.getPath()))
                || !("https".equals(url.getScheme()) || (local && "http".equals(url.getScheme())))) {
            throw new IllegalArgumentException("Invalid site");
        }
        return url.getScheme() + "://" + url.getAuthority();
    }

    public static final class Configure extends TeamAction {}
    public static final class Projects extends TeamAction {}
    public static final class Handoffs extends TeamAction {}
    public static final class Review extends TeamAction {}

    @Override public void actionPerformed(@NotNull AnActionEvent event) {
        Project project = event.getProject();
        PropertiesComponent prefs = PropertiesComponent.getInstance();
        String base = prefs.getValue(KEY, "http://localhost:8080");
        if (this instanceof Configure) {
            String input = Messages.showInputDialog(project, "请输入 Argus AI 站点根地址", TITLE,
                    Messages.getQuestionIcon(), base, null);
            if (input != null) {
                try { prefs.setValue(KEY, origin(input)); }
                catch (IllegalArgumentException bad) {
                    Messages.showErrorDialog(project, "请使用 HTTPS 根地址或本机 http://localhost:8080", TITLE);
                }
            }
        } else if (this instanceof Review) {
            if (project == null || project.getBasePath() == null) {
                Messages.showErrorDialog(project, "请先打开本地 Git 项目。", TITLE);
                return;
            }
            String dir = project.getBasePath();
            ApplicationManager.getApplication().executeOnPooledThread(() -> {
                try {
                    String text = staged(dir);
                    ApplicationManager.getApplication().invokeLater(() -> {
                        if (project.isDisposed()) return;
                        if (Messages.showYesNoDialog(project, "确认覆盖剪贴板并复制 " + text.length()
                                + " 字符？请在审查页面粘贴并核对内容。", TITLE, Messages.getQuestionIcon()) == Messages.YES) {
                            CopyPasteManager.getInstance().setContents(new StringSelection(text));
                            BrowserUtil.browse(origin(base) + "/reports?new=1");
                        }
                    });
                } catch (Exception e) {
                    ApplicationManager.getApplication().invokeLater(() -> {
                        if (!project.isDisposed()) Messages.showErrorDialog(project,
                            "未能读取暂存变更，请确认 Git 可用、已暂存文件且内容不超过 60000 字符。", TITLE);
                    });
                }
            });
        } else {
            BrowserUtil.browse(origin(base) + (this instanceof Projects ? "/projects" : "/handoffs"));
        }
    }

    static String staged(String dir) throws Exception {
        Process git = new ProcessBuilder("git", "-c", "core.quotePath=false", "diff", "--cached",
                "--no-ext-diff", "--no-textconv", "--no-color")
                .directory(new File(dir)).redirectError(ProcessBuilder.Redirect.DISCARD).start();
        var timeout = java.util.concurrent.CompletableFuture.delayedExecutor(15, TimeUnit.SECONDS);
        timeout.execute(() -> { if (git.isAlive()) git.destroyForcibly(); });
        try (var stream = git.getInputStream()) {
            byte[] bytes = stream.readNBytes(512001);
            if (bytes.length > 512000 || !git.waitFor(15, TimeUnit.SECONDS) || git.exitValue() != 0)
                throw new IllegalArgumentException();
            String result = new String(bytes, StandardCharsets.UTF_8);
            if (result.isBlank() || result.length() > 60000) throw new IllegalArgumentException();
            return result;
        } finally {
            if (git.isAlive()) git.destroyForcibly();
        }
    }
}
