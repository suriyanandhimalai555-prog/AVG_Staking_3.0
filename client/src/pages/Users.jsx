import React, { useState, useMemo, useEffect, useRef } from "react";
import { FaEllipsisV, FaUser, FaEnvelope, FaPhone, FaWallet, FaCalendarAlt, FaFileExcel } from "react-icons/fa";
import axios from "axios";
import { useNavigate } from "react-router-dom";
import * as XLSX from "xlsx";

const Users = () => {
    const navigate = useNavigate();

    const [users, setUsers] = useState([]);
    const [loading, setLoading] = useState(true);

    const [deleteUserId, setDeleteUserId] = useState(null);
    const [search, setSearch] = useState("");
    const [page, setPage] = useState(1);
    const [rowsPerPage, setRowsPerPage] = useState(10);

    const [menuOpen, setMenuOpen] = useState(null);
    const [viewUser, setViewUser] = useState(null);
    const [editUser, setEditUser] = useState(null);

    const dropdownRef = useRef(null);

    useEffect(() => {
        const handleClickOutside = (event) => {
            if (dropdownRef.current && !dropdownRef.current.contains(event.target)) {
                if (!event.target.closest(".action-trigger")) {
                    setMenuOpen(null);
                }
            }
        };
        document.addEventListener("mousedown", handleClickOutside);
        return () => document.removeEventListener("mousedown", handleClickOutside);
    }, []);

    const filteredUsers = useMemo(() => {
        const searchValue = search.trim().toLowerCase();

        if (!searchValue) return users;

        return users.filter((user) => {
            return (
                String(user.username || "").toLowerCase().includes(searchValue) ||
                String(user.email || "").toLowerCase().includes(searchValue) ||
                String(user.phone || "").toLowerCase().includes(searchValue) ||
                String(user.userCode || "").toLowerCase().includes(searchValue)
            );
        });
    }, [users, search]);

    const totalPages = Math.max(1, Math.ceil(filteredUsers.length / rowsPerPage));

    const paginatedUsers = useMemo(() => {
        const start = (page - 1) * rowsPerPage;
        return filteredUsers.slice(start, start + rowsPerPage);
    }, [filteredUsers, page, rowsPerPage]);

    const toggleStatus = async (id) => {
        try {
            const token = localStorage.getItem("token");
            const user = users.find((u) => u.id === id);
            const newStatus = !user.status;

            await axios.put(
                `${import.meta.env.VITE_APP_BASE_URL}/api/users/${id}/status`,
                { status: newStatus },
                {
                    headers: { Authorization: `Bearer ${token}` },
                }
            );

            setUsers((prev) =>
                prev.map((u) => (u.id === id ? { ...u, status: newStatus } : u))
            );
        } catch (err) {
            console.error(err);
            alert("Failed to update status");
        }
    };

    const formatDateTime = (value) => {
        if (!value) return "-";

        const date = new Date(value);
        if (isNaN(date.getTime())) return "-";

        const day = String(date.getDate()).padStart(2, "0");
        const month = String(date.getMonth() + 1).padStart(2, "0");
        const year = date.getFullYear();

        let hours = date.getHours();
        const minutes = String(date.getMinutes()).padStart(2, "0");
        const seconds = String(date.getSeconds()).padStart(2, "0");

        const ampm = hours >= 12 ? "PM" : "AM";
        hours = hours % 12;
        hours = hours ? hours : 12;

        const formattedHours = String(hours).padStart(2, "0");
        return `${day}/${month}/${year}, ${formattedHours}:${minutes}:${seconds} ${ampm}`;
    };

    useEffect(() => {
        const fetchUsers = async () => {
            try {
                const token = localStorage.getItem("token");
                const res = await axios.get(
                    `${import.meta.env.VITE_APP_BASE_URL}/api/users`,
                    {
                        headers: {
                            Authorization: `Bearer ${token}`,
                        },
                    }
                );

                const formatted = res.data.map((u) => {
                    const walletBal = Number(u.wallet_balance || 0);
                    return {
                        id: u.id,
                        username: u.name || "",
                        userCode: u.user_code || "",
                        email: u.email || "",
                        phone: u.phone || "",
                        totalDeposit: Number(u.total_deposit || 0),
                        levelIncome: Number(u.level_income || 0),
                        directIncome: Number(u.direct_income || 0),
                        roiIncome: Number(u.roi_income || 0),
                        walletBalance: walletBal,
                        avgCoin: Number(u.avg_coin ?? walletBal / 25),
                        wallet: `$${walletBal.toFixed(2)}`,
                        created: formatDateTime(u.created_at),
                        status: u.login_status ?? false,
                        active: u.has_active_plan ?? false,
                    };
                });

                setUsers(formatted);
            } catch (err) {
                console.error(err);
                alert("Failed to fetch users");
            } finally {
                setLoading(false);
            }
        };

        fetchUsers();
    }, []);

    // ================= EXCEL EXPORT FUNCTION =================
    const handleDownloadExcel = () => {
        if (filteredUsers.length === 0) {
            alert("No user records available to export.");
            return;
        }

        const excelData = filteredUsers.map((user, index) => ({
            "S.No": index + 1,
            "User Name": user.username || "-",
            "Code": user.userCode || "-",
            "Mail": user.email || "-",
            "Phone Number": user.phone || "-",
            "Total Deposit": Number(user.totalDeposit.toFixed(2)),
            "Level Income": Number(user.levelIncome.toFixed(2)),
            "Direct Income": Number(user.directIncome.toFixed(2)),
            "ROI Income": Number(user.roiIncome.toFixed(2)),
            "Wallet Balance": Number(user.walletBalance.toFixed(2)),
            "Avg Coin": Number((user.walletBalance / 25).toFixed(4)),
        }));

        const worksheet = XLSX.utils.json_to_sheet(excelData);

        // Auto-adjust column widths for readability
        worksheet["!cols"] = [
            { wch: 6 },  // S.No
            { wch: 22 }, // User Name
            { wch: 15 }, // Code
            { wch: 28 }, // Mail
            { wch: 16 }, // Phone Number
            { wch: 15 }, // Total Deposit
            { wch: 15 }, // Level Income
            { wch: 15 }, // Direct Income
            { wch: 15 }, // ROI Income
            { wch: 16 }, // Wallet Balance
            { wch: 15 }, // Avg Coin
        ];

        const workbook = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(workbook, worksheet, "Users_Report");

        const dateStr = new Date().toISOString().split("T")[0];
        XLSX.writeFile(workbook, `Users_Financial_Report_${dateStr}.xlsx`);
    };

    const handleLoginAsUser = async (id) => {
        try {
            const token = localStorage.getItem("token");
            const res = await axios.post(
                `${import.meta.env.VITE_APP_BASE_URL}/api/auth/login-as-user/${id}`,
                {},
                {
                    headers: {
                        Authorization: `Bearer ${token}`,
                    },
                }
            );

            localStorage.setItem("token", res.data.token);
            localStorage.setItem("role", res.data.role);
            localStorage.setItem("user_code", res.data.user_code);

            navigate(res.data.redirectTo || "/user-dashboard");
        } catch (err) {
            console.error(err);
            alert(err?.response?.data?.message || "Failed to login as user");
        }
    };

    const handleEditChange = (e) => {
        const { name, value } = e.target;
        setEditUser({ ...editUser, [name]: value });
    };

    const saveEdit = async () => {
        try {
            const token = localStorage.getItem("token");
            await axios.put(
                `${import.meta.env.VITE_APP_BASE_URL}/api/users/${editUser.id}`,
                {
                    name: editUser.username,
                    email: editUser.email,
                    phone: editUser.phone,
                },
                {
                    headers: { Authorization: `Bearer ${token}` },
                }
            );

            setUsers(users.map((u) => (u.id === editUser.id ? editUser : u)));
            setEditUser(null);
        } catch (err) {
            alert("Failed to update user");
        }
    };

    const confirmDelete = async () => {
        try {
            const token = localStorage.getItem("token");
            await axios.delete(
                `${import.meta.env.VITE_APP_BASE_URL}/api/users/${deleteUserId}`,
                {
                    headers: { Authorization: `Bearer ${token}` },
                }
            );

            setUsers(users.filter((u) => u.id !== deleteUserId));
            setDeleteUserId(null);
        } catch (err) {
            alert("Failed to delete user");
        }
    };

    const getPagination = () => {
        const pages = [];
        const maxVisible = 5;

        if (totalPages <= 1) return [1];

        let start = Math.max(page - 2, 1);
        let end = Math.min(start + maxVisible - 1, totalPages);

        if (end - start < maxVisible - 1) {
            start = Math.max(end - maxVisible + 1, 1);
        }

        if (start > 1) {
            pages.push(1);
            if (start > 2) pages.push("...");
        }

        for (let i = start; i <= end; i++) {
            pages.push(i);
        }

        if (end < totalPages) {
            if (end < totalPages - 1) pages.push("...");
            pages.push(totalPages);
        }

        return pages;
    };

    return (
        <div className="w-full max-w-7xl mx-auto space-y-8 text-slate-800 select-none bg-white/90 p-6 rounded-2xl shadow-md">
            {/* Header Card */}
            <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4 pb-6 border-b border-slate-200">
                <div>
                    <h2 className="text-2xl sm:text-3xl font-black tracking-tight text-slate-900">User Management</h2>
                    <p className="text-xs sm:text-sm text-slate-500 mt-1 font-medium">Manage platform authorization profiles and records</p>
                </div>

                <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 w-full md:w-auto">
                    <button
                        onClick={handleDownloadExcel}
                        disabled={loading || filteredUsers.length === 0}
                                    className="px-4 py-2.5 text-xs font-bold rounded-xl bg-emerald-50 text-emerald-700 border border-emerald-200 hover:bg-emerald-100 transition-all flex items-center justify-center gap-2 shadow-xs active:scale-95 cursor-pointer"

                    >
                        <FaFileExcel className="text-base" />
                        <span>Download Excel</span>
                    </button>
                    <div className="relative w-full sm:w-72 lg:w-80">
                        <input
                            type="text"
                            placeholder="Search by Name, Email, Phone or Code..."
                            value={search}
                            onChange={(e) => {
                                setSearch(e.target.value);
                                setPage(1);
                            }}
                            className="w-full bg-white border border-slate-300 rounded-xl py-2.5 px-4 text-sm text-slate-800 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-[#0437cc] focus:bg-white shadow-xs transition duration-200"
                        />
                    </div>

                </div>
            </div>

            {/* Table Layout */}
            <div className="bg-white border border-slate-200/90 rounded-2xl shadow-xs overflow-hidden">
                <div className="overflow-x-auto w-full">
                    <table className="w-full min-w-[1000px] border-collapse text-left text-sm">
                        <thead>
                            <tr className="border-b border-slate-200 bg-slate-50/70 text-slate-600 font-bold tracking-wider text-xs uppercase">
                                <th className="py-4 px-5 w-16 text-center">S.No</th>
                                <th className="py-4 px-6">Username</th>
                                <th className="py-4 px-6">Email</th>
                                <th className="py-4 px-5 text-center">Active</th>
                                <th className="py-4 px-6">Phone</th>
                                <th className="py-4 px-6">Wallet</th>
                                <th className="py-4 px-5 text-center">Status</th>
                                <th className="py-4 px-6">Created</th>
                                <th className="py-4 px-6 text-center w-24">Actions</th>
                            </tr>
                        </thead>

                        <tbody className="divide-y divide-slate-100">
                            {loading ? (
                                <tr>
                                    <td colSpan="9" className="py-12 text-center text-slate-500">
                                        <div className="flex flex-col items-center gap-3">
                                            <div className="w-8 h-8 border-4 border-[#0437cc] border-t-transparent rounded-full animate-spin"></div>
                                            <span>Fetching profiles data...</span>
                                        </div>
                                    </td>
                                </tr>
                            ) : paginatedUsers.length === 0 ? (
                                <tr>
                                    <td colSpan="9" className="py-12 text-center text-slate-500">
                                        No matching profiles records found.
                                    </td>
                                </tr>
                            ) : (
                                paginatedUsers.map((user, index) => (
                                    <tr key={user.id} onClick={() => setViewUser(user)} className="hover:bg-slate-50/80 transition duration-150 group cursor-pointer">
                                        <td className="py-4 px-5 text-center font-medium text-slate-500">
                                            {(page - 1) * rowsPerPage + index + 1}
                                        </td>
                                        <td className="py-4 px-6 font-bold text-slate-900">
                                            <div className="flex flex-col">
                                                <span className="group-hover:text-[#0437cc] transition-colors">{user.username}</span>
                                                <span className="text-xs font-mono font-medium text-slate-400 mt-0.5">{user.userCode || "N/A"}</span>
                                            </div>
                                        </td>
                                        <td className="py-4 px-6 text-slate-600 max-w-[200px] truncate">{user.email}</td>
                                        <td className="py-4 px-5 text-center">
                                            <span
                                                className={`inline-flex px-2.5 py-1 text-xs font-bold rounded-md ${
                                                    user.active
                                                        ? "bg-emerald-50 text-emerald-600 border border-emerald-200"
                                                        : "bg-amber-50 text-amber-600 border border-amber-200"
                                                }`}
                                            >
                                                {user.active ? "Active" : "Inactive"}
                                            </span>
                                        </td>
                                        <td className="py-4 px-6 text-slate-700 font-medium">{user.phone}</td>
                                        <td className="py-4 px-6 text-emerald-600 font-bold">{user.wallet}</td>
                                        <td className="py-4 px-5 text-center" onClick={(e) => e.stopPropagation()}>
                                            <label className="relative inline-flex items-center cursor-pointer justify-center select-none">
                                                <input
                                                    type="checkbox"
                                                    checked={user.status}
                                                    onChange={() => toggleStatus(user.id)}
                                                    className="sr-only peer"
                                                />
                                                <div className="w-10 h-5 bg-slate-300 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-[#0437cc] shadow-xs"></div>
                                            </label>
                                        </td>
                                        <td className="py-4 px-6 text-slate-500 text-xs font-medium">{user.created}</td>

                                        {/* DROPDOWN MENU CELL */}
                                        <td className="py-4 px-6 text-center relative overflow-visible" onClick={(e) => e.stopPropagation()}>
                                            <button
                                                onClick={(e) => {
                                                    e.stopPropagation();
                                                    setMenuOpen(menuOpen === user.id ? null : user.id);
                                                }}
                                                className="action-trigger p-2 text-slate-400 hover:text-slate-800 rounded-lg hover:bg-slate-100 transition duration-150 focus:outline-none cursor-pointer"
                                            >
                                                <FaEllipsisV className="pointer-events-none" />
                                            </button>

                                            {menuOpen === user.id && (
                                                <div
                                                    ref={dropdownRef}
                                                    className="absolute right-12 top-2 w-36 bg-white border border-slate-200 rounded-xl shadow-xl z-50 overflow-hidden divide-y divide-slate-100 text-left"
                                                >
                                                    <button
                                                        onClick={(e) => { e.stopPropagation(); setViewUser(user); setMenuOpen(null); }}
                                                        className="w-full text-left px-4 py-2.5 text-xs font-medium text-slate-700 hover:bg-slate-50 transition cursor-pointer"
                                                    >
                                                        View Profile
                                                    </button>
                                                    <button
                                                        onClick={(e) => { e.stopPropagation(); setEditUser(user); setMenuOpen(null); }}
                                                        className="w-full text-left px-4 py-2.5 text-xs font-medium text-slate-700 hover:bg-slate-50 transition cursor-pointer"
                                                    >
                                                        Edit Info
                                                    </button>
                                                    <button
                                                        onClick={async (e) => { e.stopPropagation(); setMenuOpen(null); await handleLoginAsUser(user.id); }}
                                                        className="w-full text-left px-4 py-2.5 text-xs font-semibold text-[#0437cc] hover:bg-[#eef2fc] transition cursor-pointer"
                                                    >
                                                        Login System
                                                    </button>
                                                    <button
                                                        onClick={(e) => { e.stopPropagation(); setDeleteUserId(user.id); setMenuOpen(null); }}
                                                        className="w-full text-left px-4 py-2.5 text-xs font-semibold text-rose-600 hover:bg-rose-50 transition cursor-pointer"
                                                    >
                                                        Delete Record
                                                    </button>
                                                </div>
                                            )}
                                        </td>
                                    </tr>
                                ))
                            )}
                        </tbody>
                    </table>
                </div>

                {/* Pagination Bottom */}
                <div className="flex flex-col sm:flex-row items-center justify-between gap-4 border-t border-slate-200 p-5 bg-slate-50/50">
                    <div className="flex items-center gap-2.5 text-xs font-medium text-slate-500">
                        <span>Rows per page</span>
                        <select
                            value={rowsPerPage}
                            onChange={(e) => {
                                setRowsPerPage(Number(e.target.value));
                                setPage(1);
                            }}
                            className="bg-white border border-slate-300 rounded-lg py-1 px-2.5 text-slate-700 focus:outline-none focus:ring-1 focus:ring-[#0437cc] transition"
                        >
                            <option value={10}>10</option>
                            <option value={25}>25</option>
                            <option value={50}>50</option>
                        </select>
                    </div>

                    <div className="flex items-center gap-1">
                        <button
                            disabled={page === 1}
                            onClick={() => setPage((p) => Math.max(1, p - 1))}
                            className="h-8 w-8 inline-flex items-center justify-center rounded-lg border border-slate-300 bg-white text-sm text-slate-700 transition hover:bg-slate-100 disabled:opacity-30 disabled:pointer-events-none active:scale-95 cursor-pointer"
                        >
                            {"<"}
                        </button>

                        {getPagination().map((p, i) =>
                            p === "..." ? (
                                <span key={i} className="px-2 text-slate-400 text-sm tracking-wider">...</span>
                            ) : (
                                <button
                                    key={i}
                                    onClick={() => setPage(p)}
                                    className={`h-8 w-8 inline-flex items-center justify-center rounded-lg text-xs font-bold transition duration-150 active:scale-95 cursor-pointer ${
                                        page === p
                                            ? "bg-[#0437cc] text-white shadow-xs"
                                            : "border border-slate-300 bg-white text-slate-700 hover:bg-slate-100"
                                    }`}
                                >
                                    {p}
                                </button>
                            )
                        )}

                        <button
                            disabled={page === totalPages}
                            onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                            className="h-8 w-8 inline-flex items-center justify-center rounded-lg border border-slate-300 bg-white text-sm text-slate-700 transition hover:bg-slate-100 disabled:opacity-30 disabled:pointer-events-none active:scale-95 cursor-pointer"
                        >
                            {">"}
                        </button>
                    </div>
                </div>
            </div>

            {/* VIEW PROFILE MODAL */}
            {viewUser && (
                <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-xs">
                    <div className="w-full max-w-lg bg-white border border-slate-200 rounded-2xl shadow-xl overflow-hidden">
                        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 bg-slate-50">
                            <h3 className="text-base font-bold text-slate-900 tracking-wide">User Account Profile</h3>
                            <button onClick={() => setViewUser(null)} className="text-slate-400 hover:text-slate-700 transition text-sm cursor-pointer">✕</button>
                        </div>

                        <div className="p-6 space-y-4">
                            <div className="flex items-center gap-3.5 bg-slate-50 border border-slate-200/80 px-4 py-3 rounded-xl">
                                <FaUser className="text-[#0437cc] text-base flex-shrink-0" />
                                <div className="flex flex-col">
                                    <span className="text-[11px] uppercase tracking-wider text-slate-400 font-bold">Username</span>
                                    <span className="text-sm font-semibold text-slate-900 mt-0.5">{viewUser.username}</span>
                                    <span className="text-xs text-slate-500 font-mono mt-0.5">Code: {viewUser.userCode || "N/A"}</span>
                                </div>
                            </div>
                            <div className="flex items-center gap-3.5 bg-slate-50 border border-slate-200/80 px-4 py-3 rounded-xl">
                                <FaEnvelope className="text-[#3b52d4] text-base flex-shrink-0" />
                                <div className="flex flex-col">
                                    <span className="text-[11px] uppercase tracking-wider text-slate-400 font-bold">Email Address</span>
                                    <span className="text-sm font-medium text-slate-800 mt-0.5">{viewUser.email}</span>
                                </div>
                            </div>
                            <div className="flex items-center gap-3.5 bg-slate-50 border border-slate-200/80 px-4 py-3 rounded-xl">
                                <FaPhone className="text-emerald-600 text-base flex-shrink-0" />
                                <div className="flex flex-col">
                                    <span className="text-[11px] uppercase tracking-wider text-slate-400 font-bold">Phone Number</span>
                                    <span className="text-sm font-medium text-slate-800 mt-0.5">{viewUser.phone}</span>
                                </div>
                            </div>
                            <div className="grid grid-cols-2 gap-4">
                                <div className="flex items-center gap-3 bg-slate-50 border border-slate-200/80 px-4 py-3 rounded-xl">
                                    <FaWallet className="text-amber-500 text-sm flex-shrink-0" />
                                    <div className="flex flex-col">
                                        <span className="text-[11px] uppercase tracking-wider text-slate-400 font-bold">Wallet Bal</span>
                                        <span className="text-sm font-bold text-emerald-600 mt-0.5">{viewUser.wallet}</span>
                                    </div>
                                </div>
                                <div className="flex items-center gap-3 bg-slate-50 border border-slate-200/80 px-4 py-3 rounded-xl">
                                    <div className={`w-2.5 h-2.5 rounded-full ${viewUser.active ? "bg-emerald-500" : "bg-amber-500"} flex-shrink-0`} />
                                    <div className="flex flex-col">
                                        <span className="text-[11px] uppercase tracking-wider text-slate-400 font-bold">Plan Status</span>
                                        <span className="text-sm font-bold text-slate-800 mt-0.5">{viewUser.active ? "Active" : "Inactive"}</span>
                                    </div>
                                </div>
                            </div>
                            <div className="flex items-center gap-3.5 bg-slate-50 border border-slate-200/80 px-4 py-3 rounded-xl">
                                <FaCalendarAlt className="text-slate-400 text-base flex-shrink-0" />
                                <div className="flex flex-col">
                                    <span className="text-[11px] uppercase tracking-wider text-slate-400 font-bold">Created System timestamp</span>
                                    <span className="text-xs text-slate-600 font-medium mt-0.5">{viewUser.created}</span>
                                </div>
                            </div>
                        </div>

                        <div className="px-6 py-4 bg-slate-50 border-t border-slate-200 flex justify-end">
                            <button
                                onClick={() => setViewUser(null)}
                                className="px-5 py-2 text-xs font-semibold rounded-xl border border-slate-300 bg-white text-slate-700 hover:bg-slate-100 transition active:scale-95 cursor-pointer"
                            >
                                Close View
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* EDIT MODAL */}
            {editUser && (
                <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-xs">
                    <div className="w-full max-w-lg bg-white border border-slate-200 rounded-2xl shadow-xl overflow-hidden">
                        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 bg-slate-50">
                            <h3 className="text-base font-bold text-slate-900 tracking-wide">Modify Member Account</h3>
                            <button onClick={() => setEditUser(null)} className="text-slate-400 hover:text-slate-700 transition text-sm cursor-pointer">✕</button>
                        </div>

                        <div className="p-6 space-y-4">
                            <div className="space-y-1.5">
                                <label className="text-xs font-semibold text-slate-600">Username Profile Name</label>
                                <input
                                    name="username"
                                    value={editUser.username}
                                    onChange={handleEditChange}
                                    className="w-full bg-slate-50 border border-slate-300 rounded-xl py-2.5 px-4 text-sm text-slate-800 focus:outline-none focus:ring-2 focus:ring-[#0437cc] focus:bg-white transition duration-200"
                                />
                            </div>

                            <div className="space-y-1.5">
                                <label className="text-xs font-semibold text-slate-600">Email Address Contact</label>
                                <input
                                    name="email"
                                    value={editUser.email}
                                    onChange={handleEditChange}
                                    className="w-full bg-slate-50 border border-slate-300 rounded-xl py-2.5 px-4 text-sm text-slate-800 focus:outline-none focus:ring-2 focus:ring-[#0437cc] focus:bg-white transition duration-200"
                                />
                            </div>

                            <div className="space-y-1.5">
                                <label className="text-xs font-semibold text-slate-600">Mobile Phone Number</label>
                                <input
                                    name="phone"
                                    value={editUser.phone}
                                    onChange={handleEditChange}
                                    className="w-full bg-slate-50 border border-slate-300 rounded-xl py-2.5 px-4 text-sm text-slate-800 focus:outline-none focus:ring-2 focus:ring-[#0437cc] focus:bg-white transition duration-200"
                                />
                            </div>
                        </div>

                        <div className="px-6 py-4 bg-slate-50 border-t border-slate-200 flex items-center justify-end gap-3">
                            <button
                                onClick={() => setEditUser(null)}
                                className="px-4 py-2.5 text-xs font-semibold rounded-xl border border-slate-300 bg-white text-slate-700 hover:bg-slate-100 transition active:scale-95 cursor-pointer"
                            >
                                Cancel
                            </button>
                            <button
                                onClick={saveEdit}
                                className="px-5 py-2.5 text-xs font-bold rounded-xl bg-[#0437cc] hover:bg-[#3b52d4] text-white shadow-xs transition active:scale-95 cursor-pointer"
                            >
                                Save Changes
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* DELETE MODAL */}
            {deleteUserId && (
                <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-xs">
                    <div className="w-full max-w-md bg-white border border-slate-200 rounded-2xl shadow-xl p-6 space-y-5 text-center">
                        <div className="w-12 h-12 bg-rose-50 text-rose-600 border border-rose-200 rounded-full flex items-center justify-center mx-auto text-xl font-bold">
                            ⚠️
                        </div>

                        <div className="space-y-1.5">
                            <h3 className="text-base font-bold text-slate-900">Permanently Delete Record?</h3>
                            <p className="text-xs text-slate-500 max-w-sm mx-auto leading-relaxed">
                                Are you sure you want to drop this user profile from active data sets? This operation cannot be rolled back.
                            </p>
                        </div>

                        <div className="flex items-center justify-center gap-3 pt-2">
                            <button
                                onClick={() => setDeleteUserId(null)}
                                className="w-28 py-2.5 text-xs font-semibold rounded-xl border border-slate-300 bg-white text-slate-700 hover:bg-slate-100 transition active:scale-95 cursor-pointer"
                            >
                                Cancel
                            </button>
                            <button
                                onClick={confirmDelete}
                                className="w-28 py-2.5 text-xs font-bold rounded-xl bg-rose-600 hover:bg-rose-500 text-white shadow-xs transition active:scale-95 cursor-pointer"
                            >
                                Confirm Delete
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};

export default Users;