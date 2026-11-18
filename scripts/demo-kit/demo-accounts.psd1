@{
    # demo-kit 账号的唯一来源：env.ps1 用它建号（走 cmd/admin-grant，口令由真代码做 argon2 哈希），
    # verify.ps1 用它登录。改口令只改这一处，两个脚本都跟着变。
    #
    # 口令是**本地演示口令**，不是密钥：两个账号只存在于本机的一次性验收库
    # （deepem_verify，每次 up 都会重建）。写死在这里，任何一台机器 clone 下来都能直接跑通验收。
    #
    # 注意：admin-grant 对已存在的账号只提权、不改口令。换了这里又用 -KeepData 时会登不上——
    # 那时要么去掉 -KeepData 重建库，要么先用旧口令。
    Author = @{
        Email    = 'author@demo.local'
        Username = 'demo-author'
        Display  = '验收作者'
        Password = 'demo-kit-pass'
        Role     = 'user'
    }
    Admin = @{
        Email    = 'admin@demo.local'
        Username = 'demo-admin'
        Display  = '验收管理员'
        Password = 'demo-kit-pass'
        Role     = 'admin'
    }
}
