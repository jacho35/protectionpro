"""Database setup with SQLAlchemy + SQLite."""

import os
from sqlalchemy import (create_engine, event, Column, Integer, String, Text,
                        DateTime, Float, Boolean, ForeignKey, LargeBinary,
                        UniqueConstraint)
from sqlalchemy.engine import Engine
from sqlalchemy.orm import declarative_base, sessionmaker, relationship
from datetime import datetime, timezone

DATABASE_URL = os.environ.get("DATABASE_URL", "sqlite:///./protectionpro.db")

engine = create_engine(DATABASE_URL, connect_args={"check_same_thread": False})


@event.listens_for(Engine, "connect")
def _sqlite_fk_pragma(dbapi_connection, connection_record):
    """Enable foreign-key enforcement on SQLite connections.

    SQLite ignores FK ON DELETE actions unless this pragma is set, so without
    it PlanImage.project_id (ondelete="SET NULL") would dangle after a project
    is deleted instead of being nulled for the cleanup sweep. Guarded so a
    non-SQLite backend is unaffected.
    """
    if DATABASE_URL.startswith("sqlite"):
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.close()
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
Base = declarative_base()


class Folder(Base):
    __tablename__ = "folders"

    id = Column(Integer, primary_key=True, index=True, autoincrement=True)
    name = Column(String(255), nullable=False, default="New Folder")
    parent_id = Column(Integer, ForeignKey("folders.id"), nullable=True)
    # Folders are owner-scoped (no folder sharing). Nullable so legacy rows and
    # the bootstrap-claim (assign to first admin) work; set on create.
    owner_id = Column(Integer, ForeignKey("users.id"), nullable=True, index=True)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))
    updated_at = Column(DateTime, default=lambda: datetime.now(timezone.utc),
                        onupdate=lambda: datetime.now(timezone.utc))

    owner = relationship("User", back_populates="owned_folders",
                         foreign_keys=[owner_id])
    children = relationship("Folder", backref="parent", remote_side=[id],
                            foreign_keys=[parent_id], lazy="select",
                            cascade="all, delete-orphan",
                            single_parent=True)
    projects = relationship("Project", back_populates="folder", lazy="select")


class Project(Base):
    __tablename__ = "projects"

    id = Column(Integer, primary_key=True, index=True, autoincrement=True)
    name = Column(String(255), nullable=False, default="Untitled Project")
    data = Column(Text, nullable=False)  # JSON string of the full project
    base_mva = Column(Float, default=100.0)
    frequency = Column(Integer, default=50)
    folder_id = Column(Integer, ForeignKey("folders.id"), nullable=True)
    # Owner of the project. Nullable so legacy rows and the bootstrap-claim
    # (assign existing projects to the first admin) work; set on create.
    owner_id = Column(Integer, ForeignKey("users.id"), nullable=True, index=True)
    # Bumped on every save; a client that sends the version it loaded is refused
    # (409) if someone else saved in between, instead of overwriting them.
    version = Column(Integer, nullable=False, default=1, server_default="1")
    # Who made the last save (or rename): the save-conflict dialogs name them.
    updated_by_id = Column(Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))
    updated_at = Column(DateTime, default=lambda: datetime.now(timezone.utc),
                        onupdate=lambda: datetime.now(timezone.utc))

    folder = relationship("Folder", back_populates="projects")
    owner = relationship("User", back_populates="owned_projects",
                         foreign_keys=[owner_id])
    shares = relationship("ProjectShare", back_populates="project",
                          cascade="all, delete-orphan")
    revisions = relationship("Revision", back_populates="project", cascade="all, delete-orphan",
                             order_by="Revision.created_at.desc()")


class Revision(Base):
    __tablename__ = "revisions"

    id = Column(Integer, primary_key=True, index=True, autoincrement=True)
    project_id = Column(Integer, ForeignKey("projects.id"), nullable=False, index=True)
    data = Column(Text, nullable=False)  # Full ProjectData JSON snapshot
    label = Column(String(255), nullable=False, default="")  # e.g. "Manual save", "Auto-save"
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))

    project = relationship("Project", back_populates="revisions")


class PlanImage(Base):
    """Background site/floor-plan images for the Plan Markup workspace.

    Stored as BLOBs in the DB (not in the project JSON) so the potentially
    multi-MB rasters never bloat Project.data or the per-save Revision
    snapshots — the project JSON references these rows by integer id only.
    Rows are immutable once written (id never reused with different bytes),
    which is why GET can be cached aggressively.
    """
    __tablename__ = "plan_images"

    id = Column(Integer, primary_key=True, index=True, autoincrement=True)
    # SET NULL on project delete so orphaned images can be swept by cleanup
    # rather than cascade-deleted (older revisions may still reference them).
    project_id = Column(Integer, ForeignKey("projects.id", ondelete="SET NULL"),
                        nullable=True, index=True)
    # The uploader. Access to an image = its uploader, or anyone with access to
    # its project. NULL only on rows that predate the column and had no project.
    owner_id = Column(Integer, ForeignKey("users.id", ondelete="SET NULL"),
                      nullable=True, index=True)
    kind = Column(String(16), nullable=False, default="raster")   # 'raster' | 'pdf'
    name = Column(String(255), nullable=False, default="")
    mime = Column(String(64), nullable=False, default="image/png")
    width = Column(Integer, default=0)      # raster px (0 for pdf kind)
    height = Column(Integer, default=0)
    size_bytes = Column(Integer, default=0)
    data = Column(LargeBinary, nullable=False)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))


class User(Base):
    __tablename__ = "users"

    id = Column(Integer, primary_key=True, index=True, autoincrement=True)
    # Email is stored lowercased/stripped by the route; unique for login.
    email = Column(String(255), unique=True, nullable=False, index=True)
    password_hash = Column(String(255), nullable=False)
    name = Column(String(255), nullable=False, default="")
    is_admin = Column(Boolean, nullable=False, default=False)
    # Library approver: may review company-library submissions without being an administrator.
    is_approver = Column(Boolean, nullable=False, default=False)
    is_active = Column(Boolean, nullable=False, default=True)
    # Bumped on password change/reset, deactivation and demotion: tokens carry the
    # value they were issued under and stop working once it moves on.
    token_version = Column(Integer, nullable=False, default=0)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))

    owned_projects = relationship("Project", back_populates="owner",
                                  foreign_keys="Project.owner_id")
    owned_folders = relationship("Folder", back_populates="owner",
                                 foreign_keys="Folder.owner_id")


class ProjectShare(Base):
    """A grant of access to a project for a specific (non-owner) user."""
    __tablename__ = "project_shares"

    id = Column(Integer, primary_key=True, autoincrement=True)
    project_id = Column(Integer, ForeignKey("projects.id", ondelete="CASCADE"),
                        nullable=False, index=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"),
                     nullable=False, index=True)
    role = Column(String(8), nullable=False, default="view")   # 'view' | 'edit'
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))

    __table_args__ = (UniqueConstraint("project_id", "user_id",
                                       name="uq_share_project_user"),)

    project = relationship("Project", back_populates="shares")
    user = relationship("User")


class Invite(Base):
    """A single-use registration invite generated by an admin."""
    __tablename__ = "invites"

    id = Column(Integer, primary_key=True, autoincrement=True)
    code = Column(String(64), unique=True, nullable=False, index=True)
    email = Column(String(255), nullable=True)   # optional restriction / prefill
    created_by = Column(Integer, ForeignKey("users.id"), nullable=False)
    used_by = Column(Integer, ForeignKey("users.id"), nullable=True)
    used_at = Column(DateTime, nullable=True)
    expires_at = Column(DateTime, nullable=True)
    is_admin = Column(Boolean, nullable=False, default=False)   # the invitee joins as an administrator
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))

    creator = relationship("User", foreign_keys=[created_by])
    consumer = relationship("User", foreign_keys=[used_by])


class UserLibrary(Base):
    """A user's own component libraries (cables, transformers, CBs, fuses, load
    classes) — the app-level library, not part of any project. One row per user;
    `data` is the whole JSON document the Settings modal edits."""
    __tablename__ = "user_libraries"

    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    data = Column(Text, nullable=False)
    updated_at = Column(DateTime, default=lambda: datetime.now(timezone.utc),
                        onupdate=lambda: datetime.now(timezone.utc))


class UserDefaultRates(Base):
    """A user's own "default rates" — the starting rate set they can load into a new
    project's rate library. One JSON document per user, replaced whole."""
    __tablename__ = "user_default_rates"

    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    data = Column(Text, nullable=False)
    updated_at = Column(DateTime, default=lambda: datetime.now(timezone.utc),
                        onupdate=lambda: datetime.now(timezone.utc))


class SharedLibrary(Base):
    """A named component library shared between users (cables, transformers, CBs,
    fuses, load classes). Owned by one user; members get view/edit like project
    shares. At most one library is the admin-designated company standard, which
    every user reads without being a member."""
    __tablename__ = "shared_libraries"

    id = Column(Integer, primary_key=True, autoincrement=True)
    name = Column(String(255), nullable=False, default="Shared library")
    owner_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"),
                      nullable=False, index=True)
    is_company_default = Column(Boolean, nullable=False, default=False)
    # Currency symbol/code for this library's rates (BOQ prices); None = not set.
    currency = Column(String(8), nullable=True)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))
    updated_at = Column(DateTime, default=lambda: datetime.now(timezone.utc),
                        onupdate=lambda: datetime.now(timezone.utc))

    owner = relationship("User")
    members = relationship("SharedLibraryMember", back_populates="library",
                           cascade="all, delete-orphan", passive_deletes=True)
    entries = relationship("SharedLibraryEntry", back_populates="library",
                           cascade="all, delete-orphan", passive_deletes=True)


class SharedLibraryMember(Base):
    """A grant of access to a shared library for a specific (non-owner) user."""
    __tablename__ = "shared_library_members"

    id = Column(Integer, primary_key=True, autoincrement=True)
    library_id = Column(Integer, ForeignKey("shared_libraries.id", ondelete="CASCADE"),
                        nullable=False, index=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"),
                     nullable=False, index=True)
    role = Column(String(8), nullable=False, default="view")   # 'view' | 'edit'
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))

    __table_args__ = (UniqueConstraint("library_id", "user_id",
                                       name="uq_libmember_library_user"),)

    library = relationship("SharedLibrary", back_populates="members")
    user = relationship("User")


class SharedLibraryEntry(Base):
    """One library entry. Stored per entry (not as one document) with a version so
    concurrent edits by different members are detected instead of overwritten."""
    __tablename__ = "shared_library_entries"

    id = Column(Integer, primary_key=True, autoincrement=True)
    library_id = Column(Integer, ForeignKey("shared_libraries.id", ondelete="CASCADE"),
                        nullable=False, index=True)
    kind = Column(String(16), nullable=False)       # cables|transformers|cbs|fuses|loadClasses
    entry_id = Column(String(128), nullable=False)  # the entry's own id
    data = Column(Text, nullable=False)              # entry JSON
    version = Column(Integer, nullable=False, default=1)
    # Retired: hidden from pickers but still resolvable, so projects using it are unaffected.
    retired = Column(Boolean, nullable=False, default=False)
    updated_by = Column(Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    updated_at = Column(DateTime, default=lambda: datetime.now(timezone.utc),
                        onupdate=lambda: datetime.now(timezone.utc))

    __table_args__ = (UniqueConstraint("library_id", "kind", "entry_id",
                                       name="uq_libentry_library_kind_id"),)

    library = relationship("SharedLibrary", back_populates="entries")
    editor = relationship("User", foreign_keys=[updated_by])


class AppSetting(Base):
    """Tiny key/value store — persists the JWT secret across restarts."""
    __tablename__ = "app_settings"

    key = Column(String(64), primary_key=True)
    value = Column(Text, nullable=False)


class PasswordReset(Base):
    """A single-use, short-lived password-reset token (only its SHA-256 is stored)."""
    __tablename__ = "password_resets"

    id = Column(Integer, primary_key=True, autoincrement=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    token_hash = Column(String(64), unique=True, nullable=False, index=True)
    expires_at = Column(DateTime, nullable=False)
    used_at = Column(DateTime, nullable=True)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))


class DeviceAuth(Base):
    """A pending "sign in with a link" request (device-code flow) from a non-browser
    client such as the MCP server. Only the SHA-256 of the secret device code is stored;
    the short user code is what the person sees and approves in the app."""
    __tablename__ = "device_auths"

    id = Column(Integer, primary_key=True, autoincrement=True)
    device_hash = Column(String(64), unique=True, nullable=False, index=True)
    user_code = Column(String(16), unique=True, nullable=False, index=True)
    client_name = Column(String(80), default="")
    status = Column(String(12), default="pending")      # pending | approved | denied | used
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=True)
    expires_at = Column(DateTime, nullable=False)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))


class OAuthClient(Base):
    """An MCP client that registered itself (RFC 7591 dynamic client registration).
    Public client: no secret, PKCE protects the code exchange."""
    __tablename__ = "oauth_clients"

    client_id = Column(String(64), primary_key=True)
    client_name = Column(String(80), default="")
    redirect_uris = Column(Text, default="[]")          # JSON list
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))


class OAuthAuthRequest(Base):
    """One authorization request: waits for the person to approve in the app, then
    carries the one-time code (stored as a SHA-256) until the client swaps it."""
    __tablename__ = "oauth_requests_codes"

    id = Column(String(64), primary_key=True)           # the consent id in /#mcp-consent=<id>
    client_id = Column(String(64), ForeignKey("oauth_clients.client_id", ondelete="CASCADE"), nullable=False)
    redirect_uri = Column(String(500), nullable=False)
    state = Column(String(500), default="")
    code_challenge = Column(String(128), nullable=False)
    scope_requested = Column(String(80), default="")
    scope = Column(String(80), default="")              # what was approved
    status = Column(String(12), default="pending")      # pending | approved | denied | used
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=True)
    code_hash = Column(String(64), nullable=True, index=True)
    grant_id = Column(Integer, nullable=True)            # grant minted from this code (reuse => revoke)
    expires_at = Column(DateTime, nullable=False)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))


class OAuthGrant(Base):
    """A client's standing access for one user. Holds the current refresh token (hashed)
    and the one before it, so presenting a rotated-out token is detected as theft."""
    __tablename__ = "oauth_refresh_tokens"

    id = Column(Integer, primary_key=True, autoincrement=True)
    client_id = Column(String(64), ForeignKey("oauth_clients.client_id", ondelete="CASCADE"), nullable=False)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    scope = Column(String(80), default="mcp:read")
    refresh_hash = Column(String(64), unique=True, nullable=False, index=True)
    prev_hash = Column(String(64), nullable=True, index=True)
    expires_at = Column(DateTime, nullable=False)
    revoked = Column(Boolean, default=False)
    last_used_at = Column(DateTime, nullable=True)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))


class Notification(Base):
    """One in-app notification for one user (the notifications center).

    Rows that share a `group_key` while still unread are coalesced into one row
    whose `count` goes up (e.g. a busy shared project does not flood the list).
    `link` is a small JSON locator the client turns into navigation.
    """
    __tablename__ = "notifications"

    id = Column(Integer, primary_key=True, autoincrement=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"),
                     nullable=False, index=True)
    actor_id = Column(Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    category = Column(String(16), nullable=False, index=True)   # 'libraries' | 'projects' | 'approvals'
    kind = Column(String(48), nullable=False)
    message = Column(Text, nullable=False)
    message_many = Column(Text, nullable=True)   # used instead of `message` when count > 1; {count} filled in
    count = Column(Integer, nullable=False, default=1)
    link = Column(Text, nullable=True)           # JSON, e.g. {"type":"project","id":3}
    group_key = Column(String(128), nullable=True, index=True)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc), index=True)
    read_at = Column(DateTime, nullable=True)

    actor = relationship("User", foreign_keys=[actor_id])


class LibrarySubmission(Base):
    """A user's proposal to add / change one entry of the company standard library.

    A snapshot of the entry plus a note; the company library is untouched until an admin
    approves. `batch` groups entries submitted together (e.g. a set of rate prices).
    status: pending | changes_requested | approved | rejected."""
    __tablename__ = "library_submissions"

    id = Column(Integer, primary_key=True, autoincrement=True)
    submitter_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    library_id = Column(Integer, ForeignKey("shared_libraries.id", ondelete="CASCADE"), nullable=False, index=True)
    kind = Column(String(16), nullable=False)
    entry_id = Column(String(128), nullable=False)
    data = Column(Text, nullable=False)
    note = Column(Text, nullable=False, default="")
    change_type = Column(String(8), nullable=False, default="new")      # 'new' | 'change'
    base_version = Column(Integer, nullable=True)                       # company entry version it was based on
    status = Column(String(20), nullable=False, default="pending", index=True)
    decision_note = Column(Text, nullable=False, default="")
    decided_by = Column(Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    decided_at = Column(DateTime, nullable=True)
    batch = Column(String(36), nullable=True, index=True)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))
    updated_at = Column(DateTime, default=lambda: datetime.now(timezone.utc),
                        onupdate=lambda: datetime.now(timezone.utc))

    submitter = relationship("User", foreign_keys=[submitter_id])
    decider = relationship("User", foreign_keys=[decided_by])


class LibraryActivity(Base):
    """Append-only log of what happened to shared libraries and their entries: entry
    created / updated / deleted / retired, company standard designated / cleared, members,
    currency, ownership. Entry rows keep the data written, so a history can show what changed."""
    __tablename__ = "library_activity"

    id = Column(Integer, primary_key=True, autoincrement=True)
    library_id = Column(Integer, ForeignKey("shared_libraries.id", ondelete="SET NULL"), nullable=True, index=True)
    library_name = Column(String(255), nullable=False, default="")
    user_id = Column(Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    by = Column(String(255), nullable=False, default="")          # who, as written then
    action = Column(String(32), nullable=False, index=True)
    kind = Column(String(16), nullable=True)
    entry_id = Column(String(128), nullable=True, index=True)
    version = Column(Integer, nullable=True)
    data = Column(Text, nullable=True)
    detail = Column(Text, nullable=False, default="")
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc), index=True)


class NotificationPref(Base):
    """A user's choice about getting notifications by email (only when the server has email set up)."""
    __tablename__ = "notification_prefs"

    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    email_enabled = Column(Boolean, nullable=False, default=False)
    categories = Column(Text, nullable=False, default='["libraries","projects","approvals"]')


class IdCounter(Base):
    """Highest id ever given out per table (see _never_reuse_id)."""
    __tablename__ = "id_counters"

    name = Column(String(64), primary_key=True)
    last = Column(Integer, nullable=False)


# SQLite gives a new row max(id)+1, so deleting the newest row hands its id to the next
# one. A token or live socket that still names the old id would then reach the new row.
_NO_REUSE = (User, Project)


def _never_reuse_id(mapper, connection, target):
    if target.id is not None or connection.dialect.name != "sqlite":
        return
    from sqlalchemy import text
    t = mapper.local_table.name   # a mapped table name, never user input
    top = f"(SELECT COALESCE(MAX(id), 0) FROM {t})"
    target.id = connection.execute(text(
        f"INSERT INTO id_counters (name, last) VALUES (:t, {top} + 1) "
        f"ON CONFLICT(name) DO UPDATE SET last = MAX(last, {top}) + 1 RETURNING last"), {"t": t}).scalar_one()


for _m in _NO_REUSE:
    event.listen(_m, "before_insert", _never_reuse_id)


def _seed_id_counters():
    """Start the counters at the highest id present, so a row deleted before the first
    insert after an upgrade does not free its id (idempotent)."""
    if engine.dialect.name != "sqlite":
        return
    from sqlalchemy import text
    with engine.begin() as conn:
        for m in _NO_REUSE:
            t = m.__tablename__
            top = f"(SELECT COALESCE(MAX(id), 0) FROM {t})"
            conn.execute(text(
                f"INSERT INTO id_counters (name, last) VALUES (:t, {top}) "
                f"ON CONFLICT(name) DO UPDATE SET last = MAX(last, {top})"), {"t": t})


def init_db():
    Base.metadata.create_all(bind=engine)
    _seed_id_counters()
    _migrate_add_folder_id()
    _migrate_add_owner_id("projects")
    _migrate_add_owner_id("folders")
    _migrate_add_invite_is_admin()
    _migrate_add_library_currency()
    _migrate_add_entry_retired()
    _migrate_add_user_approver()
    _migrate_add_user_token_version()
    _migrate_add_plan_image_owner()
    _migrate_add_project_version()
    _migrate_add_project_updated_by()


def _migrate_add_project_version():
    """Add projects.version (optimistic-concurrency counter) to a legacy DB."""
    from sqlalchemy import inspect, text
    insp = inspect(engine)
    if "projects" in insp.get_table_names():
        columns = [c["name"] for c in insp.get_columns("projects")]
        if "version" not in columns:
            with engine.begin() as conn:
                conn.execute(text("ALTER TABLE projects ADD COLUMN version INTEGER NOT NULL DEFAULT 1"))


def _migrate_add_project_updated_by():
    """Add projects.updated_by_id (who saved last) to a legacy DB."""
    from sqlalchemy import inspect, text
    insp = inspect(engine)
    if "projects" in insp.get_table_names():
        columns = [c["name"] for c in insp.get_columns("projects")]
        if "updated_by_id" not in columns:
            with engine.begin() as conn:
                conn.execute(text("ALTER TABLE projects ADD COLUMN updated_by_id INTEGER"))


def _migrate_add_folder_id():
    """Add folder_id column to projects table if it doesn't exist (legacy DB migration)."""
    from sqlalchemy import inspect, text
    insp = inspect(engine)
    if "projects" in insp.get_table_names():
        columns = [c["name"] for c in insp.get_columns("projects")]
        if "folder_id" not in columns:
            with engine.begin() as conn:
                conn.execute(text("ALTER TABLE projects ADD COLUMN folder_id INTEGER REFERENCES folders(id)"))


def _migrate_add_owner_id(table: str):
    """Add owner_id column to an existing table if missing (legacy DB migration).

    `create_all` never alters existing tables, so a populated production DB
    needs this idempotent ALTER (mirrors _migrate_add_folder_id). `table` is a
    fixed internal literal, never user input.
    """
    from sqlalchemy import inspect, text
    insp = inspect(engine)
    if table in insp.get_table_names():
        columns = [c["name"] for c in insp.get_columns(table)]
        if "owner_id" not in columns:
            with engine.begin() as conn:
                conn.execute(text(
                    f"ALTER TABLE {table} ADD COLUMN owner_id INTEGER REFERENCES users(id)"))


def _migrate_add_invite_is_admin():
    """Add invites.is_admin to an existing DB (idempotent; no Alembic here)."""
    from sqlalchemy import inspect, text
    insp = inspect(engine)
    if "invites" in insp.get_table_names():
        if "is_admin" not in [c["name"] for c in insp.get_columns("invites")]:
            with engine.begin() as conn:
                conn.execute(text("ALTER TABLE invites ADD COLUMN is_admin BOOLEAN NOT NULL DEFAULT 0"))


def _migrate_add_library_currency():
    """Add shared_libraries.currency to an existing DB (idempotent; no Alembic here)."""
    from sqlalchemy import inspect, text
    insp = inspect(engine)
    if "shared_libraries" in insp.get_table_names():
        if "currency" not in [c["name"] for c in insp.get_columns("shared_libraries")]:
            with engine.begin() as conn:
                conn.execute(text("ALTER TABLE shared_libraries ADD COLUMN currency VARCHAR(8)"))


def _migrate_add_entry_retired():
    """Add shared_library_entries.retired to an existing DB (idempotent; no Alembic here)."""
    from sqlalchemy import inspect, text
    insp = inspect(engine)
    if "shared_library_entries" in insp.get_table_names():
        if "retired" not in [c["name"] for c in insp.get_columns("shared_library_entries")]:
            with engine.begin() as conn:
                conn.execute(text("ALTER TABLE shared_library_entries ADD COLUMN retired BOOLEAN NOT NULL DEFAULT 0"))


def _migrate_add_user_approver():
    """Add users.is_approver to an existing DB (idempotent; no Alembic here)."""
    from sqlalchemy import inspect, text
    insp = inspect(engine)
    if "users" in insp.get_table_names():
        if "is_approver" not in [c["name"] for c in insp.get_columns("users")]:
            with engine.begin() as conn:
                conn.execute(text("ALTER TABLE users ADD COLUMN is_approver BOOLEAN NOT NULL DEFAULT 0"))


def _migrate_add_user_token_version():
    """Add users.token_version to an existing DB (idempotent; no Alembic here)."""
    from sqlalchemy import inspect, text
    insp = inspect(engine)
    if "users" in insp.get_table_names():
        if "token_version" not in [c["name"] for c in insp.get_columns("users")]:
            with engine.begin() as conn:
                conn.execute(text("ALTER TABLE users ADD COLUMN token_version INTEGER NOT NULL DEFAULT 0"))


def _migrate_add_plan_image_owner():
    """Add plan_images.owner_id and backfill it from the project owner (idempotent)."""
    from sqlalchemy import inspect, text
    insp = inspect(engine)
    if "plan_images" in insp.get_table_names():
        if "owner_id" not in [c["name"] for c in insp.get_columns("plan_images")]:
            with engine.begin() as conn:
                conn.execute(text("ALTER TABLE plan_images ADD COLUMN owner_id INTEGER REFERENCES users(id)"))
        with engine.begin() as conn:
            conn.execute(text(
                "UPDATE plan_images SET owner_id = (SELECT owner_id FROM projects "
                "WHERE projects.id = plan_images.project_id) "
                "WHERE owner_id IS NULL AND project_id IS NOT NULL"))


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
