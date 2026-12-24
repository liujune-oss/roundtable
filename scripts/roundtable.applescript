use framework "Foundation"
use scripting additions

property serverTask : missing value
property address : "http://127.0.0.1:4317"

on ready()
    try
        set reply to do shell script "/usr/bin/curl --noproxy '*' -fsS --max-time 1 " & address & "/api/import-info"
        return reply contains "\"protocol\":\"roundtable-brief-v1\""
    on error
        return false
    end try
end ready

on run
    set silentLaunch to (current application's NSProcessInfo's processInfo()'s arguments()'s containsObject:"--no-open") as boolean
    if not ready() then
        set rootDir to current application's NSBundle's mainBundle()'s bundlePath()'s stringByDeletingLastPathComponent()
        set serverTask to current application's NSTask's new()
        serverTask's setLaunchPath:"/bin/zsh"
        serverTask's setArguments:{(rootDir as text) & "/启动圆桌.command", "--serve"}
        serverTask's |launch|()
        repeat 150 times
            if ready() then exit repeat
            if not (serverTask's isRunning() as boolean) then exit repeat
            delay 0.2
        end repeat
    end if
    if not ready() then
        if not silentLaunch then display alert "圆桌启动失败" message "请检查 4317 端口和项目目录，详情见 ~/Library/Logs/Roundtable.log。"
        quit
        return
    end if
    if not silentLaunch then open location address
    if serverTask is missing value then quit
end run

on reopen
    open location address
end reopen

on idle
    if serverTask is not missing value then
        if not (serverTask's isRunning() as boolean) then quit
    end if
    return 5
end idle

on quit
    if serverTask is not missing value then
        if serverTask's isRunning() as boolean then serverTask's terminate()
        set serverTask to missing value
    end if
    continue quit
end quit
